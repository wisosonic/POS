import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHardwareStore, describeScanner, HardwareConfigError, parseScannerConfig } from '../src/hardware';
import { createCodeSplitter, createScanFeed, createScannerReader, MAX_CODE_LENGTH } from '../src/scanner';
import { createTillServer, type TillServer } from '../src/tillServer';

// The scanner that is not a keyboard, slice H4 (docs/19 §3): a COM port or network scanner is read by the till's own server, cut into
// codes, and handed to the screen through a small feed. Nothing here touches a real scanner or port.

type Spawn = typeof nodeSpawn;
type FakeChild = EventEmitter & {
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  env: Record<string, string>;
  kill: () => boolean;
};

/** A made-up PowerShell child: says READY when it is spawned (unless told not to), then sends whatever the test writes to `stdout`. */
function fakeComSpawn(opts: { ready?: boolean } = {}) {
  const children: FakeChild[] = [];
  const spawn = ((_cmd: string, _args: string[], options: { env: Record<string, string> }) => {
    const child = new EventEmitter() as FakeChild;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.env = options.env;
    child.kill = () => {
      child.killed = true;
      return true;
    };
    children.push(child);
    if (opts.ready !== false) setImmediate(() => child.stderr.write('READY\n'));
    return child;
  }) as unknown as Spawn;
  return { spawn, children };
}
const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('cutting a scanner’s output into codes', () => {
  const run = (...chunks: (string | Uint8Array)[]) => {
    const codes: string[] = [];
    const s = createCodeSplitter((c) => codes.push(c));
    for (const c of chunks) s.feed(c);
    return codes;
  };

  it('gives one code per line, whatever ends the line: CR, LF or both', () => {
    expect(run('5287000107945\r')).toEqual(['5287000107945']);
    expect(run('111\n222\n')).toEqual(['111', '222']);
    expect(run('111\r\n222\r\n333\r')).toEqual(['111', '222', '333']);
  });

  it('puts a code back together when it arrives in pieces, and waits for the end of the line', () => {
    expect(run('52870', '00107', '945\r')).toEqual(['5287000107945']);
    expect(run('12345')).toEqual([]); // no end of line yet
    expect(run(Buffer.from('ABC-1'), Buffer.from('23\r\n'))).toEqual(['ABC-123']);
  });

  it('drops empty lines and control characters, and keeps any text as a code (rule 8: a barcode is any string)', () => {
    expect(run('\r\n\r\n  \r')).toEqual([]);
    expect(run('\u0002123\u0003\r')).toEqual(['123']);
    expect(run('ab-12 /x\r')).toEqual(['ab-12 /x']);
    expect(run('12345670\r', 'XYZ\r')).toEqual(['12345670', 'XYZ']); // an EAN-8 and an arbitrary code, no checksum asked
  });

  it('drops a line that is too long to be a barcode, and a flood with no end of line', () => {
    expect(run(`${'1'.repeat(MAX_CODE_LENGTH + 1)}\r`, '42\r')).toEqual(['42']);
    expect(run('9'.repeat(MAX_CODE_LENGTH * 3), '\r', '77\r')).toEqual(['77']);
  });
});

describe('the feed of scans', () => {
  it('numbers the codes and gives only the ones after a number, oldest first', () => {
    const feed = createScanFeed();
    expect(feed.head()).toBe(0);
    feed.push('a');
    feed.push('b');
    feed.push('c');
    expect(feed.head()).toBe(3);
    expect(feed.since(0).map((s) => s.code)).toEqual(['a', 'b', 'c']);
    expect(feed.since(2).map((s) => s.code)).toEqual(['c']);
    expect(feed.since(3)).toEqual([]);
  });

  it('never replays an old scan to a page that was away', () => {
    let t = 1_000;
    const feed = createScanFeed({ maxAgeMs: 10_000, now: () => t });
    feed.push('old');
    t += 10_001;
    feed.push('new');
    expect(feed.since(0).map((s) => s.code)).toEqual(['new']);
  });

  it('keeps only the newest ones', () => {
    const feed = createScanFeed({ keep: 3 });
    for (const c of ['1', '2', '3', '4', '5']) feed.push(c);
    expect(feed.since(0).map((s) => s.code)).toEqual(['3', '4', '5']);
  });

  it('waits for a code, answers at once when there is one, and gives up empty after the time', async () => {
    const feed = createScanFeed();
    const waiting = feed.wait(0, 1000);
    setTimeout(() => feed.push('x'), 10);
    expect((await waiting).map((s) => s.code)).toEqual(['x']);
    expect((await feed.wait(0, 1000)).map((s) => s.code)).toEqual(['x']); // already there
    const started = Date.now();
    expect(await feed.wait(1, 50)).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);
  });

  it('lets go of a waiting screen when it hangs up or the server closes', async () => {
    const feed = createScanFeed();
    const gone = new AbortController();
    const a = feed.wait(0, 60_000, gone.signal);
    const b = feed.wait(0, 60_000);
    gone.abort();
    expect(await a).toEqual([]);
    feed.closeAll();
    expect(await b).toEqual([]);
  });
});

describe('the scanner setting', () => {
  it('accepts a COM port or a network address with the printer rules, and nothing else', () => {
    expect(parseScannerConfig({ transport: 'com', port: 'com5' })).toEqual({ transport: 'com', port: 'COM5', baudRate: 9600 });
    expect(parseScannerConfig({ transport: 'lan', host: '192.168.1.70', port: 4001 })).toEqual({
      transport: 'lan',
      host: '192.168.1.70',
      port: 4001,
    });
    for (const bad of [
      null,
      {},
      { transport: 'keyboard' },
      { transport: 'windows', name: 'x' },
      { transport: 'com', port: 'COM1; calc' },
      { transport: 'lan', host: '8.8.8.8' },
    ])
      expect(() => parseScannerConfig(bad)).toThrow(HardwareConfigError);
  });

  it('is described in words, and kept beside the printer and drawer without taking them down', () => {
    expect(describeScanner(null)).toBe('Keyboard scanner (nothing to set up)');
    expect(describeScanner({ transport: 'com', port: 'COM5', baudRate: 9600 })).toBe('COM5 at 9600');
    const dir = mkdtempSync(join(tmpdir(), 'till-hw-scanner-'));
    try {
      const store = createHardwareStore(dir);
      const all = {
        printer: { transport: 'windows', name: 'POS-80' } as const,
        drawer: { transport: 'printer', pin: 2, pulseMs: 50 } as const,
        scanner: { transport: 'com', port: 'COM5', baudRate: 19200 } as const,
      };
      store.save(all);
      expect(createHardwareStore(dir).load()).toEqual(all);
      writeFileSync(join(dir, 'hardware.json'), JSON.stringify({ ...all, scanner: { transport: 'lan', host: '8.8.8.8' } }));
      expect(store.load()).toEqual({ ...all, scanner: null }); // a bad scanner takes nothing else with it
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the reader', () => {
  it('COM: asks Windows for the port and speed, says connected when it is open, and feeds every code', async () => {
    const { spawn, children } = fakeComSpawn();
    const feed = createScanFeed();
    const reader = createScannerReader({ load: () => ({ transport: 'com', port: 'COM5', baudRate: 19200 }), feed, spawn });
    expect(reader.status().state).toBe('off');
    reader.reload();
    expect(reader.status().state).toBe('connecting');
    await until(() => reader.status().state === 'connected');
    expect(children[0]!.env.POS_PORT).toBe('COM5');
    expect(children[0]!.env.POS_BAUD).toBe('19200');
    children[0]!.stdout.write('52870001');
    children[0]!.stdout.write('07945\r\n12345670\r');
    await until(() => feed.head() === 2);
    expect(feed.since(0).map((s) => s.code)).toEqual(['5287000107945', '12345670']);
    expect(reader.status().lastScanAt).not.toBeNull();
    reader.stop();
    expect(children[0]!.killed).toBe(true);
    expect(reader.status().state).toBe('off');
  });

  it('COM: a port that cannot be opened is an error with the reason, and it is tried again by itself', async () => {
    const { spawn, children } = fakeComSpawn({ ready: false });
    const reader = createScannerReader({
      load: () => ({ transport: 'com', port: 'COM5', baudRate: 9600 }),
      feed: createScanFeed(),
      spawn,
      reconnectMs: [10, 20],
    });
    reader.reload();
    children[0]!.stderr.write('Cannot open COM5: Access to the port is denied\n');
    children[0]!.emit('exit', 3);
    await until(() => reader.status().state === 'error');
    expect(reader.status().detail).toBe('Cannot open COM5: Access to the port is denied');
    await until(() => children.length >= 2); // the second try
    children[1]!.stderr.write('READY\n');
    await until(() => reader.status().state === 'connected');
    reader.stop();
  });

  it('a changed setting stops the old reader and hears nothing more from it', async () => {
    const { spawn, children } = fakeComSpawn();
    const feed = createScanFeed();
    let config: { transport: 'com'; port: string; baudRate: number } | null = { transport: 'com', port: 'COM5', baudRate: 9600 };
    const reader = createScannerReader({ load: () => config, feed, spawn });
    reader.reload();
    await until(() => reader.status().state === 'connected');
    config = { transport: 'com', port: 'COM6', baudRate: 9600 };
    reader.reload();
    expect(children[0]!.killed).toBe(true);
    children[0]!.stdout.write('LATE\r'); // the old port still talking
    await until(() => reader.status().state === 'connected');
    expect(children[1]!.env.POS_PORT).toBe('COM6');
    await new Promise((r) => setTimeout(r, 20));
    expect(feed.since(0)).toEqual([]);
    config = null; // back to a keyboard scanner: nothing to read
    reader.reload();
    expect(children[1]!.killed).toBe(true);
    expect(reader.status().state).toBe('off');
  });

  it('LAN: connects to the scanner, feeds its codes, and reports when it goes away', async () => {
    let socket: net.Socket | null = null;
    const open = new Set<net.Socket>();
    const server = net.createServer((s) => {
      socket = s;
      open.add(s);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const feed = createScanFeed();
    const reader = createScannerReader({ load: () => ({ transport: 'lan', host: '127.0.0.1', port }), feed, reconnectMs: [20, 40] });
    try {
      reader.reload();
      await until(() => reader.status().state === 'connected');
      socket!.write('4001\r\n4002\r\n');
      await until(() => feed.head() === 2);
      expect(feed.since(0).map((s) => s.code)).toEqual(['4001', '4002']);
      socket!.destroy(); // the scanner switches off
      await until(() => reader.status().state !== 'connected');
      await until(() => reader.status().state === 'connected'); // and is found again when it is back
    } finally {
      reader.stop();
      await new Promise<void>((r) => {
        for (const s of open) s.destroy();
        server.close(() => r());
      });
    }
  });

  it('test: waits for one code from a setting that is not saved, pauses the live reader meanwhile and then resumes it', async () => {
    const { spawn, children } = fakeComSpawn();
    const feed = createScanFeed();
    const reader = createScannerReader({ load: () => ({ transport: 'com', port: 'COM5', baudRate: 9600 }), feed, spawn });
    reader.reload();
    await until(() => reader.status().state === 'connected');
    const trying = reader.test({ transport: 'com', port: 'COM9', baudRate: 115200 }, 2000);
    expect(children[0]!.killed).toBe(true); // COM5's reader let go
    await until(() => children.length === 2);
    expect(children[1]!.env.POS_PORT).toBe('COM9');
    children[1]!.stdout.write('TEST-77\r');
    expect(await trying).toEqual({ ok: true, code: 'TEST-77' });
    expect(children[1]!.killed).toBe(true);
    expect(feed.head()).toBe(0); // a test scan is not a sale scan
    await until(() => children.length === 3); // the saved setting is read again
    expect(children[2]!.env.POS_PORT).toBe('COM5');
    reader.stop();
  });

  it('test: says why when nothing is scanned or the port cannot be opened', async () => {
    const { spawn, children } = fakeComSpawn();
    const reader = createScannerReader({ load: () => null, feed: createScanFeed(), spawn });
    const quiet = await reader.test({ transport: 'com', port: 'COM9', baudRate: 9600 }, 60);
    expect(quiet.ok).toBe(false);
    expect(quiet.ok ? '' : quiet.detail).toContain('Nothing was scanned');
    const failing = reader.test({ transport: 'com', port: 'COM9', baudRate: 9600 }, 2000);
    await until(() => children.length === 2);
    children[1]!.stderr.write('Cannot open COM9: busy\n');
    children[1]!.emit('exit', 3);
    const r = await failing;
    expect(r).toEqual({ ok: false, detail: 'Cannot open COM9: busy' });
  });
});

describe('the till server scanner routes', () => {
  let branch: http.Server;
  let till: TillServer;
  let tillPort = 0;
  let dir = '';
  const com = fakeComSpawn();

  const call = (method: string, path: string, body?: unknown, token?: string, signal?: AbortSignal) =>
    new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port: tillPort,
          path,
          method,
          signal,
          headers: {
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, json: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} });
          });
        },
      );
      req.on('error', reject);
      req.end(data);
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'till-scanner-routes-'));
    branch = http.createServer((req, res) => {
      const role =
        req.headers.authorization === 'Bearer admin-token'
          ? 'admin'
          : req.headers.authorization === 'Bearer cashier-token'
            ? 'cashier'
            : null;
      if (req.url === '/api/v1/me' && role)
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ user: { role } }));
      res.writeHead(401).end('{}');
    });
    const branchPort = await new Promise<number>((r) => branch.listen(0, '127.0.0.1', () => r((branch.address() as AddressInfo).port)));
    till = createTillServer({
      dataDir: dir,
      port: 0,
      defaultBranchServer: `http://127.0.0.1:${branchPort}`,
      connectTimeoutMs: 800,
      link: { enabled: false },
      catalog: { enabled: false },
      scanner: { spawn: com.spawn, reconnectMs: [10, 20], testMs: 150 },
    });
    tillPort = await till.listen('127.0.0.1');
  });
  afterAll(async () => {
    await till.close(); // must not hang on a screen that is still waiting for a scan
    await new Promise<void>((r) => {
      branch.closeAllConnections();
      branch.close(() => r());
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it('says there is no scanner to read until one is saved (a keyboard scanner needs nothing)', async () => {
    const r = await call('GET', '/till/scanner');
    expect(r.json.configured).toBe(false);
    expect(r.json.state).toBe('off');
    expect(r.json.seq).toBe(0);
    expect(com.children).toHaveLength(0);
    expect((await call('GET', '/till/scans?after=0')).json).toEqual({ seq: 0, scans: [] });
  });

  it('needs an admin to save a scanner, and refuses a setting that is not allowed', async () => {
    expect((await call('PUT', '/till/hardware', { scanner: null })).status).toBe(401);
    expect((await call('PUT', '/till/hardware', { scanner: { transport: 'com', port: 'COM5' } }, 'cashier-token')).status).toBe(403);
    expect((await call('PUT', '/till/hardware', { scanner: { transport: 'lan', host: '8.8.8.8' } }, 'admin-token')).status).toBe(400);
    expect((await call('PUT', '/till/hardware', { scanner: { transport: 'keyboard' } }, 'admin-token')).status).toBe(400);
    expect(com.children).toHaveLength(0);
  });

  it('saving a scanner starts reading it at once, and its codes reach the screen', async () => {
    const saved = await call('PUT', '/till/hardware', { scanner: { transport: 'com', port: 'COM5', baudRate: 19200 } }, 'admin-token');
    expect(saved.status).toBe(200);
    expect(saved.json.scanner).toEqual({ transport: 'com', port: 'COM5', baudRate: 19200 });
    expect(saved.json.scannerDescription).toBe('COM5 at 19200');
    await until(() => com.children.length === 1);
    expect(com.children[0]!.env.POS_PORT).toBe('COM5');
    await until(() => (com.children.length === 1 ? true : false));
    const head = (await call('GET', '/till/scanner')).json;
    expect(head.configured).toBe(true);
    const after = Number(head.seq);

    com.children[0]!.stdout.write('5287000107945\r');
    const got = await call('GET', `/till/scans?after=${after}&wait=2`);
    expect(got.json.scans).toEqual([{ seq: after + 1, code: '5287000107945' }]);
    expect(got.json.seq).toBe(after + 1);
    expect((await call('GET', `/till/scans?after=${after + 1}`)).json.scans).toEqual([]); // nothing new
  });

  it('a screen that is waiting is answered the moment a code is read', async () => {
    const before = Number((await call('GET', '/till/scanner')).json.seq);
    const started = Date.now();
    const waiting = call('GET', `/till/scans?after=${before}&wait=20`);
    setTimeout(() => com.children[0]!.stdout.write('4006381333931\r'), 40);
    const r = await waiting;
    expect(Date.now() - started).toBeLessThan(3000);
    expect((r.json.scans as { code: string }[]).map((s) => s.code)).toEqual(['4006381333931']);
  });

  it('refuses a bad question, and lets go of a screen that hung up', async () => {
    expect((await call('GET', '/till/scans?after=-1')).status).toBe(400);
    expect((await call('GET', '/till/scans?after=x')).status).toBe(400);
    expect((await call('GET', '/till/scans?after=0&wait=26')).status).toBe(400);
    const gone = new AbortController();
    const hung = call('GET', '/till/scans?after=999999&wait=25', undefined, undefined, gone.signal).catch(() => 'aborted');
    await new Promise((r) => setTimeout(r, 30));
    gone.abort();
    expect(await hung).toBe('aborted'); // and afterAll proves the server still closes
  });

  it('tests a scanner before it is saved: the code read, or why nothing was', async () => {
    expect((await call('POST', '/till/hardware/test-scan', {}, 'cashier-token')).status).toBe(403);
    expect((await call('POST', '/till/hardware/test-scan', { scanner: { transport: 'lan', host: '8.8.8.8' } }, 'admin-token')).status).toBe(
      400,
    );
    const spawned = com.children.length;
    const trying = call('POST', '/till/hardware/test-scan', { scanner: { transport: 'com', port: 'COM9' } }, 'admin-token');
    await until(() => com.children.length === spawned + 1);
    com.children[spawned]!.stdout.write('TEST-1\r');
    expect((await trying).json).toEqual({ ok: true, code: 'TEST-1' });
    expect((await call('GET', '/till/hardware')).json.scanner).toEqual({ transport: 'com', port: 'COM5', baudRate: 19200 }); // trying is not saving
    const quiet = await call('POST', '/till/hardware/test-scan', { scanner: { transport: 'com', port: 'COM9' } }, 'admin-token');
    expect(quiet.json.ok).toBe(false);
    expect(String(quiet.json.detail)).toContain('Nothing was scanned');
  });

  it('going back to a keyboard scanner stops reading the port, and a keyboard scanner has nothing to test', async () => {
    const live = com.children.filter((c) => !c.killed);
    expect((await call('PUT', '/till/hardware', { scanner: null }, 'admin-token')).json.scanner).toBeNull();
    expect(live.every((c) => c.killed)).toBe(true);
    expect((await call('GET', '/till/scanner')).json.configured).toBe(false);
    const none = await call('POST', '/till/hardware/test-scan', {}, 'admin-token');
    expect(none.status).toBe(400);
    expect(none.json.code).toBe('NO_SCANNER');
  });
});
