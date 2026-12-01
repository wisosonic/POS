// Runs the online shop (the API) and the storefront (Vite) together in one terminal: run.bat.
// (One copy in each project folder, so each project runs alone: change one, look at the others.)

const CONFIG = {
  title: 'Online shop',
  parts: [
    {
      name: 'api',
      code: 33,
      dir: '.',
      cmd: 'npm run start',
      port: 4002,
      health: 'http://127.0.0.1:4002/api/v1/healthz',
      json: true,
      label: 'the online shop program (port 4002)',
    },
    {
      name: 'web',
      code: 35,
      dir: 'web',
      cmd: 'npm run dev',
      port: 5175,
      health: 'http://localhost:5175/shop/',
      label: 'the storefront (port 5175)',
    },
  ],
  urls: { open: 'http://localhost:5175/shop/', screens: 'http://localhost:5175/shop/', server: 'http://127.0.0.1:4002' },
  where: [
    'The storefront (hot reload while you edit):  {screens}',
    'The online shop program (the API):  {server}',
    'It needs HQ (HQ_URL, default http://127.0.0.1:4000) with a rate, a shop and a delivery area, and it must be linked once: HQ screen, Online shop,',
    'Make a link code, then  npm run link -- <code>  in this folder (docs/22-marketplace.md).',
  ],
};

// ---- the part that is the same in every project's copy of this file -----------------------------------------------------------------
//
// Runs this project's backend and its screen together in ONE terminal. Every line is marked with the name of the part it came from, Ctrl+C
// stops everything, and if one part stops by itself the others are stopped too, so nothing is left running in the background.
//
//   node scripts/run-dev.mjs [--open]      (run.bat does this after checking Node and installing what is missing)
//
// This is for trying and developing the project on this PC. A real till PC or server is set up with the scripts in scripts\windows.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const open = process.argv.includes('--open') && !process.env.RUNNER_NO_BROWSER;
const color = process.stdout.isTTY;
const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);

// A part whose folder is not there (the till screens next to the branch server, when only the branch server was copied) is left out.
const parts = CONFIG.parts.filter((p) => !p.when || existsSync(resolve(root, p.when)));
const names = parts.map((p) => p.name).join(', ');
const width = Math.max(...parts.map((p) => p.name.length));

let stopping = false;
const children = [];

// A server that logs one JSON line per event: for a person, the time, the level and the message, one line per request, and none for the
// health check this script itself keeps asking.
const requests = new Map();
const LEVEL = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'WARN', 50: 'ERROR', 60: 'FATAL' };
function readable(line) {
  if (!line.startsWith('{')) return line;
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    return line;
  }
  if (typeof e.msg !== 'string') return line;
  const time = new Date(e.time).toTimeString().slice(0, 8);
  if (e.msg === 'incoming request' && e.req) {
    requests.set(e.reqId, e.req);
    if (requests.size > 500) requests.delete(requests.keys().next().value);
    return null;
  }
  if (e.msg === 'request completed') {
    const r = requests.get(e.reqId);
    requests.delete(e.reqId);
    if (!r || r.url.endsWith('/healthz')) return null;
    return `${time} ${r.method} ${r.url} ${e.res?.statusCode} ${Math.round(e.responseTime)} ms`;
  }
  const level = LEVEL[e.level] ?? e.level;
  return `${time} ${level === 'info' ? '' : `${level} `}${e.msg}${e.err?.message ? `: ${e.err.message}` : ''}`;
}

function say(p, chunk) {
  for (const raw of String(chunk).split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const line = p.json ? readable(raw) : raw;
    if (line !== null) process.stdout.write(`${paint(p.code, `[${p.name.padEnd(width)}]`)} ${line}\n`);
  }
}

function stopAll(reason) {
  if (stopping) return;
  stopping = true;
  if (reason) process.stdout.write(`\n${reason}\n`);
  for (const c of children) {
    if (c.exitCode !== null) continue;
    // npm starts the real program as a child of its own: on Windows the whole tree has to be ended, or the port stays taken.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    else c.kill('SIGTERM');
  }
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
}

// Something already on a port is the commonest reason for "it does not start": say so plainly, before starting anything.
const taken = (port, host) =>
  new Promise((done) => {
    const s = net.connect({ port, host });
    s.once('connect', () => (s.destroy(), done(true)));
    s.once('error', () => done(false));
    s.setTimeout(800, () => (s.destroy(), done(false)));
  });
for (const p of parts) {
  if ((await taken(p.port, '127.0.0.1')) || (await taken(p.port, '::1'))) {
    process.stdout.write(
      `\nCannot start: port ${p.port}, which ${p.label} needs, is already in use. Most likely another copy is still running, in another window\nor in the background. Close it, or end the "node" programs in Task Manager, and try again.\n`,
    );
    process.exit(1);
  }
}

function launch(p) {
  // One command string (not a list of arguments) so the shell can find npm on every system without a warning.
  const child = spawn(p.cmd, {
    cwd: resolve(root, p.dir),
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '0', ...p.env },
  });
  children.push(child);
  child.stdout.on('data', (d) => say(p, d));
  child.stderr.on('data', (d) => say(p, d));
  child.on('exit', (code) => {
    if (!stopping && p.restartOn !== undefined && code === p.restartOn) {
      // A restore chosen on the Backups screen stops the server on purpose, to put the backup in place: start it again.
      children.splice(children.indexOf(child), 1);
      process.stdout.write(`\n${p.label} stopped to put a restored backup in place. Starting it again…\n`);
      launch(p);
    } else if (!stopping) {
      process.exitCode = code || 1;
      stopAll(`${p.label} stopped (exit code ${code}). Read the [${p.name}] lines above for the reason. Stopping the others too.`);
    } else if (children.every((c) => c.exitCode !== null)) process.exit(process.exitCode ?? 0);
  });
}
process.stdout.write(
  `\n  Starting ${CONFIG.title}: ${names}. Lines are marked with the part they come from. Press Ctrl+C to stop everything.\n\n`,
);
for (const p of parts) launch(p);

process.on('SIGINT', () => stopAll('Stopping everything…'));
process.on('SIGTERM', () => stopAll('Stopping everything…'));

async function up(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

// Wait until every part answers, then say where to go (and open it, when asked).
let ready = false;
for (let i = 0; i < 90 && !stopping; i++) {
  if ((await Promise.all(parts.map((p) => up(p.health)))).every(Boolean)) {
    ready = true;
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}
if (ready && !stopping) {
  process.stdout.write(`\n  ${CONFIG.title} is running.\n`);
  for (const line of CONFIG.where) process.stdout.write(`  ${line.replace(/\{(\w+)\}/g, (_m, k) => paint(1, CONFIG.urls[k]))}\n`);
  process.stdout.write('  Press Ctrl+C here to stop everything.\n\n');
  if (open) {
    const url = CONFIG.urls.open;
    const cmd =
      process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : process.platform === 'darwin'
          ? ['open', [url]]
          : ['xdg-open', [url]];
    spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref();
  }
} else if (!stopping) {
  stopAll('Not every part answered within 90 seconds. Read the lines above for the reason.');
}
