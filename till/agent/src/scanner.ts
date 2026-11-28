import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import type { ScannerConfig } from './hardware';

// A barcode scanner that is not a keyboard (docs/19-till-hardware.md §3, H4): one on a COM port (USB-serial, or Bluetooth paired in
// Windows) or on the network. The till's own server reads it, cuts what it sends into codes, and keeps the newest in a small feed
// that the screen asks for (`GET /till/scans`). The code then goes the same way a keyboard scan goes. Nothing here decides anything:
// a code is only text, and the branch server looks it up like any other (rule 8: any string is a barcode).
// COM ports are read with Windows' own serial support through a PowerShell child, like the printer (transports.ts): no extra program.

export const MAX_CODE_LENGTH = 100;

/** Cuts what a scanner sends into codes: one per line (CR, LF or both). Control characters are dropped, an overlong line is dropped whole. */
export function createCodeSplitter(onCode: (code: string) => void) {
  let rest = '';
  const emit = (text: string) => {
    // eslint-disable-next-line no-control-regex -- scanners send control characters; none belongs in a code
    const code = text.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (code && code.length <= MAX_CODE_LENGTH) onCode(code);
  };
  return {
    feed(chunk: string | Uint8Array) {
      rest += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('latin1');
      const parts = rest.split(/[\r\n]+/);
      rest = parts.pop() ?? '';
      for (const part of parts) emit(part);
      if (rest.length > MAX_CODE_LENGTH * 2) rest = ''; // no end of line in sight: not a scanner, or noise
    },
  };
}

export type Scan = { seq: number; code: string; at: number };

export type ScanFeed = {
  /** Add a code; returns its number (they only go up). */
  push(code: string): number;
  /** The number of the newest code, 0 before any. */
  head(): number;
  /** Codes newer than `after`, oldest first, ignoring any older than the feed's maximum age (a page that was away must not replay old scans). */
  since(after: number): Scan[];
  /** Codes newer than `after`; waits up to `ms` for one if there are none yet. Resolves (empty) when `signal` aborts or the feed is closed. */
  wait(after: number, ms: number, signal?: AbortSignal): Promise<Scan[]>;
  /** Answer everyone who is waiting, with nothing (the server is closing). */
  closeAll(): void;
};

export function createScanFeed(opts: { maxAgeMs?: number; keep?: number; now?: () => number } = {}): ScanFeed {
  const maxAge = opts.maxAgeMs ?? 10_000;
  const keep = opts.keep ?? 100;
  const now = opts.now ?? Date.now;
  const items: Scan[] = [];
  let seq = 0;
  const waiters = new Set<() => void>();
  const since = (after: number) => items.filter((s) => s.seq > after && now() - s.at <= maxAge);
  return {
    push(code) {
      items.push({ seq: ++seq, code, at: now() });
      if (items.length > keep) items.shift();
      for (const wake of [...waiters]) wake();
      return seq;
    },
    head: () => seq,
    since,
    wait(after, ms, signal) {
      const ready = since(after);
      if (ready.length > 0 || signal?.aborted) return Promise.resolve(ready);
      return new Promise<Scan[]>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiters.delete(done);
          signal?.removeEventListener('abort', done);
          resolve(since(after));
        };
        const timer = setTimeout(done, ms);
        waiters.add(done);
        signal?.addEventListener('abort', done);
      });
    },
    closeAll() {
      for (const wake of [...waiters]) wake();
    },
  };
}

// ---- where the bytes come from

type SourceEvents = { onData(chunk: Buffer): void; onConnected(): void; onFailed(detail: string): void };
type Source = { close(): void };

const COM_SCRIPT = `
$ErrorActionPreference = 'Stop'
$p = New-Object System.IO.Ports.SerialPort $env:POS_PORT, ([int]$env:POS_BAUD), 'None', 8, 'One'
$p.ReadTimeout = 1000
try { $p.Open() } catch { [Console]::Error.WriteLine('Cannot open ' + $env:POS_PORT + ': ' + $_.Exception.Message); exit 3 }
[Console]::Error.WriteLine('READY')
$out = [Console]::OpenStandardOutput()
$buf = New-Object byte[] 256
while ($true) {
  try { $n = $p.Read($buf, 0, 256); if ($n -gt 0) { $out.Write($buf, 0, $n); $out.Flush() } }
  catch [System.TimeoutException] { }
}
`;

type Spawn = typeof nodeSpawn;

function comSource(cfg: Extract<ScannerConfig, { transport: 'com' }>, ev: SourceEvents, spawn: Spawn): Source {
  if (process.platform !== 'win32' && spawn === nodeSpawn) {
    queueMicrotask(() => ev.onFailed('Reading a COM port needs Windows'));
    return { close() {} };
  }
  let closed = false;
  const child: ChildProcess = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', COM_SCRIPT],
    { env: { ...process.env, POS_PORT: cfg.port, POS_BAUD: String(cfg.baudRate) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let problem = '';
  child.stdout?.on('data', (c: Buffer) => ev.onData(c));
  child.stderr?.on('data', (c: Buffer) => {
    for (const line of c.toString('utf8').split(/\r?\n/)) {
      if (line.trim() === 'READY') ev.onConnected();
      else if (line.trim() && !problem) problem = line.trim();
    }
  });
  child.once('error', (e) => !closed && ev.onFailed(e.message));
  child.once('exit', (code) => !closed && ev.onFailed(problem || `The COM port reader stopped (exit ${code ?? '?'})`));
  return {
    close() {
      closed = true;
      child.kill();
    },
  };
}

function lanSource(cfg: Extract<ScannerConfig, { transport: 'lan' }>, ev: SourceEvents): Source {
  let closed = false;
  const socket = net.connect({ host: cfg.host, port: cfg.port });
  socket.setKeepAlive(true, 10_000);
  socket.once('connect', () => ev.onConnected());
  socket.on('data', (c: Buffer) => ev.onData(c));
  socket.once(
    'error',
    (e: NodeJS.ErrnoException) => !closed && ev.onFailed(`Cannot reach the scanner at ${cfg.host}:${cfg.port} (${e.code ?? e.message})`),
  );
  socket.once('close', () => !closed && ev.onFailed(`The scanner at ${cfg.host}:${cfg.port} closed the connection`));
  return {
    close() {
      closed = true;
      socket.destroy();
    },
  };
}

const openSource = (cfg: ScannerConfig, ev: SourceEvents, spawn: Spawn): Source =>
  cfg.transport === 'com' ? comSource(cfg, ev, spawn) : lanSource(cfg, ev);

// ---- the reader

export type ScannerStatus = {
  state: 'off' | 'connecting' | 'connected' | 'error';
  /** Why it is in `error`: the reader keeps trying again by itself. */
  detail: string | null;
  lastScanAt: string | null;
};

export type ScannerReader = {
  /** Read the saved setting again: stop what was running and start what is set now (nothing, for a keyboard scanner). */
  reload(): void;
  stop(): void;
  status(): ScannerStatus;
  /** Try a setting that is not saved: wait up to `timeoutMs` for one code. The live reader is paused meanwhile (a COM port has one user). */
  test(config: ScannerConfig, timeoutMs: number): Promise<{ ok: true; code: string } | { ok: false; detail: string }>;
};

export function createScannerReader(opts: {
  load: () => ScannerConfig | null;
  feed: ScanFeed;
  spawn?: Spawn;
  /** First and longest wait before trying again after the scanner is gone (default 2 s, 30 s). */
  reconnectMs?: [number, number];
  log?: (message: string) => void;
}): ScannerReader {
  const spawn = opts.spawn ?? nodeSpawn;
  const [minWait, maxWait] = opts.reconnectMs ?? [2_000, 30_000];
  const log = opts.log ?? (() => undefined);
  let status: ScannerStatus = { state: 'off', detail: null, lastScanAt: null };
  let source: Source | null = null;
  let timer: NodeJS.Timeout | null = null;
  let generation = 0; // a source from an earlier setting must not report into the current one

  const halt = () => {
    generation++;
    if (timer) clearTimeout(timer);
    timer = null;
    source?.close();
    source = null;
  };

  function connect(config: ScannerConfig, wait: number): void {
    const mine = generation;
    status = { ...status, state: 'connecting', detail: null };
    const splitter = createCodeSplitter((code) => {
      status.lastScanAt = new Date().toISOString();
      opts.feed.push(code);
    });
    source = openSource(
      config,
      {
        onData: (c) => mine === generation && splitter.feed(c),
        onConnected: () => {
          if (mine !== generation) return;
          status = { ...status, state: 'connected', detail: null };
          wait = minWait;
          log(`Scanner connected (${config.transport === 'com' ? config.port : `${config.host}:${config.port}`}).`);
        },
        onFailed: (detail) => {
          if (mine !== generation) return;
          source?.close();
          source = null;
          status = { ...status, state: 'error', detail };
          log(`Scanner not available: ${detail}. Trying again in ${Math.round(wait / 1000)} s.`);
          timer = setTimeout(() => mine === generation && connect(config, Math.min(wait * 2, maxWait)), wait);
          timer.unref();
        },
      },
      spawn,
    );
  }

  const start = () => {
    halt();
    const config = opts.load();
    if (!config) {
      status = { ...status, state: 'off', detail: null };
      return;
    }
    connect(config, minWait);
  };

  return {
    reload: start,
    stop() {
      halt();
      status = { ...status, state: 'off', detail: null };
    },
    status: () => ({ ...status }),
    async test(config, timeoutMs) {
      halt(); // pause the live reader: only one program can hold a COM port
      try {
        return await new Promise((resolve) => {
          let finished = false;
          let testSource: Source | null = null;
          const finish = (r: { ok: true; code: string } | { ok: false; detail: string }) => {
            if (finished) return;
            finished = true;
            clearTimeout(t);
            testSource?.close();
            resolve(r);
          };
          const t = setTimeout(
            () =>
              finish({
                ok: false,
                detail: 'Nothing was scanned in time. Check the port, the speed and that the scanner sends an end of line.',
              }),
            timeoutMs,
          );
          const splitter = createCodeSplitter((code) => finish({ ok: true, code }));
          testSource = openSource(
            config,
            { onData: (c) => splitter.feed(c), onConnected: () => undefined, onFailed: (d) => finish({ ok: false, detail: d }) },
            spawn,
          );
        });
      } finally {
        start(); // back to the saved setting
      }
    },
  };
}
