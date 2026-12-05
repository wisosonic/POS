import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { call, sleep } from './http';

// Starting and stopping the programs of a chain (HQ and the branch servers) as real processes, each with its own data folder and its own log. They are
// started the way the sandbox test starts them (`node --import tsx src/index.ts` from the project's own folder); nothing is imported from them.

export type Program = { name: string; child: ChildProcess; logPath: string };

/** A free port on this PC: asked of the system, so two runs (or anything else) never collide. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** Stop a process and everything it started (a `tsx` launcher has a child). */
export function killTree(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
}

export class ProcessManager {
  private readonly programs = new Map<string, Program>();

  /** `pidFile` lists what this manager started, so a lab that died can have them stopped by the next one (see `stopLeftovers`). */
  constructor(
    private readonly logsDir: string,
    private readonly pidFile: string,
  ) {
    mkdirSync(logsDir, { recursive: true });
    mkdirSync(dirname(pidFile), { recursive: true });
  }

  start(name: string, cwd: string, args: string[], env: Record<string, string>): Program {
    const logPath = join(this.logsDir, `${name}.log`);
    const log = openSync(logPath, 'a');
    const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
      cwd,
      env: { ...process.env, ALERT_WEBHOOK_URL: '', FORCE_COLOR: '0', HOST: '127.0.0.1', ...env },
      stdio: ['ignore', log, log],
      windowsHide: true,
    });
    closeSync(log);
    // A program that cannot even be started (the folder is not there) reports it here; without this the error would end the whole lab.
    child.on('error', (e) => appendFileSync(logPath, `could not be started: ${e.message}\n`));
    const program = { name, child, logPath };
    this.programs.set(name, program);
    if (child.pid) appendFileSync(this.pidFile, `${JSON.stringify({ pid: child.pid, startedAt: Date.now(), name })}\n`);
    return program;
  }

  /** Has it ended already? Then it never will answer. */
  hasExited(name: string): boolean {
    const p = this.programs.get(name);
    // `pid` is undefined when the program could not be started at all (its folder is missing, say).
    return !p || p.child.pid === undefined || p.child.exitCode !== null || p.child.signalCode !== null;
  }

  tail(name: string, lines = 15): string {
    const p = this.programs.get(name);
    if (!p) return '';
    try {
      return readFileSync(p.logPath, 'utf8').split('\n').slice(-lines).join('\n');
    } catch {
      return '';
    }
  }

  /** Wait until the program answers its health check; fail at once, with the end of its log, if it ends first. */
  async waitHealthy(name: string, baseUrl: string, path: string, timeoutMs = 90_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.hasExited(name)) throw new Error(`${name} stopped before it answered. The end of its log:\n${this.tail(name)}`);
      const r = await call(baseUrl, 'GET', path, { timeoutMs: 2000 });
      if (r.status === 200) return;
      await sleep(250);
    }
    throw new Error(`${name} did not answer within ${Math.round(timeoutMs / 1000)} s. The end of its log:\n${this.tail(name)}`);
  }

  async stop(name: string): Promise<void> {
    const p = this.programs.get(name);
    if (!p || this.hasExited(name) || !p.child.pid) return;
    killTree(p.child.pid);
    await Promise.race([new Promise<void>((r) => p.child.once('exit', () => r())), sleep(5000)]);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.programs.keys()].map((n) => this.stop(n)));
    rmSync(this.pidFile, { force: true });
  }

  /** The process id of every program that is still running (the long-run watch reads their memory). */
  pids(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, p] of this.programs) if (!this.hasExited(name) && p.child.pid) out[name] = p.child.pid;
    return out;
  }

  names(): string[] {
    return [...this.programs.keys()];
  }
}

/**
 * A lab that was killed (or crashed) leaves its chain running. The next start finds the pid file and stops those programs, but only a process that still
 * looks like the one started (a node program started at about the recorded time): a pid the system has reused for something else is never touched.
 */
export function stopLeftovers(pidFile: string): number {
  if (!existsSync(pidFile)) return 0;
  let stopped = 0;
  for (const line of readFileSync(pidFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const { pid, startedAt } = JSON.parse(line) as { pid: number; startedAt: number };
      if (isOurs(pid, startedAt)) {
        killTree(pid);
        stopped++;
      }
    } catch {
      /* a damaged line */
    }
  }
  writeFileSync(pidFile, '');
  rmSync(pidFile, { force: true });
  return stopped;
}

function isOurs(pid: number, startedAt: number): boolean {
  try {
    process.kill(pid, 0); // does it exist?
  } catch {
    return false;
  }
  if (process.platform === 'win32') {
    const r = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.ProcessName; [DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds() }`,
      ],
      { encoding: 'utf8' },
    );
    const [name, started] = (r.stdout || '').trim().split(/\r?\n/);
    return name === 'node' && Math.abs(Number(started) - startedAt) < 15_000;
  }
  const r = spawnSync('ps', ['-o', 'comm=,lstart=', '-p', String(pid)], { encoding: 'utf8' });
  const out = (r.stdout || '').trim();
  const started = Date.parse(out.replace(/^\S+\s+/, ''));
  return out.startsWith('node') && Math.abs(started - startedAt) < 15_000;
}
