import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHardwareStore, type HardwareConfig, HardwareConfigError, isPrivateIPv4, parsePrinterConfig } from '../src/hardware';
import { PrinterError, type ReceiptPrinter } from '../src/printer';
import { createTillServer, type TillServer } from '../src/tillServer';
import {
  comPrinter,
  createConfiguredPrinter,
  lanPrinter,
  listComPorts,
  listWindowsPrinters,
  type PowerShellRunner,
  testSlip,
} from '../src/transports';

// Till hardware, slice H1 (docs/19-till-hardware.md): what a setting may be, where it is kept, how the bytes reach each kind of
// printer, and the admin-only routes of the till's own server. Nothing here touches a real printer or port.

describe('printer settings (docs/19 §4)', () => {
  it('accepts the three kinds and keeps only what belongs to them', () => {
    expect(parsePrinterConfig({ transport: 'windows', name: '  POS-80 ', extra: 'x' })).toEqual({ transport: 'windows', name: 'POS-80' });
    expect(parsePrinterConfig({ transport: 'com', port: 'com5' })).toEqual({ transport: 'com', port: 'COM5', baudRate: 9600 });
    expect(parsePrinterConfig({ transport: 'com', port: 'COM12', baudRate: 115200 })).toEqual({
      transport: 'com',
      port: 'COM12',
      baudRate: 115200,
    });
    expect(parsePrinterConfig({ transport: 'lan', host: '192.168.1.50' })).toEqual({ transport: 'lan', host: '192.168.1.50', port: 9100 });
  });

  it.each([
    [{ transport: 'usb' }],
    [{}],
    ['text'],
    [null],
    [{ transport: 'windows', name: '' }],
    [{ transport: 'windows', name: 'a\u0000b' }],
    [{ transport: 'windows', name: 'x'.repeat(201) }],
    [{ transport: 'com', port: 'COM0' }],
    [{ transport: 'com', port: 'COM100' }],
    [{ transport: 'com', port: '/dev/ttyUSB0' }],
    [{ transport: 'com', port: 'COM1; calc' }],
    [{ transport: 'com', port: 'COM3', baudRate: 12345 }],
    [{ transport: 'com', port: 'COM3', baudRate: '9600' }],
    [{ transport: 'lan', host: '8.8.8.8' }],
    [{ transport: 'lan', host: 'printer.example.com' }],
    [{ transport: 'lan', host: '127.0.0.1' }],
    [{ transport: 'lan', host: '192.168.1.999' }],
    [{ transport: 'lan', host: '172.32.0.1' }],
    [{ transport: 'lan', host: '192.168.1.5', port: 0 }],
    [{ transport: 'lan', host: '192.168.1.5', port: 70000 }],
    [{ transport: 'lan', host: '192.168.1.5', port: 9100.5 }],
  ])('refuses %j', (input) => {
    expect(() => parsePrinterConfig(input)).toThrow(HardwareConfigError);
  });

  it('knows which addresses belong to a shop network', () => {
    for (const ok of ['10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.9.9', '192.168.0.10']) expect(isPrivateIPv4(ok)).toBe(true);
    for (const no of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', '1.2.3', '1.2.3.4.5', '', '0x7f.0.0.1'])
      expect(isPrivateIPv4(no)).toBe(false);
  });
});

describe('the hardware file (docs/19 §2)', () => {
  let dir = '';
  beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'till-hw-'))));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is "nothing set" until something is saved, so a till without hardware works as before', () => {
    expect(createHardwareStore(join(dir, 'none')).load()).toEqual({ printer: null, drawer: null, scanner: null });
  });

  it('keeps what was saved and can be cleared', () => {
    const store = createHardwareStore(join(dir, 'a'));
    store.save({ printer: { transport: 'lan', host: '10.0.0.7', port: 9100 }, drawer: null, scanner: null });
    expect(createHardwareStore(join(dir, 'a')).load()).toEqual({
      printer: { transport: 'lan', host: '10.0.0.7', port: 9100 },
      drawer: null,
      scanner: null,
    });
    store.save({ printer: null, drawer: null, scanner: null });
    expect(store.load()).toEqual({ printer: null, drawer: null, scanner: null });
  });

  it('treats a damaged or hand-edited file as nothing set, and never lets a bad value through', () => {
    const store = createHardwareStore(dir);
    writeFileSync(join(dir, 'hardware.json'), '{ not json');
    expect(store.load()).toEqual({ printer: null, drawer: null, scanner: null });
    writeFileSync(join(dir, 'hardware.json'), JSON.stringify({ printer: { transport: 'lan', host: '8.8.8.8' } }));
    expect(store.load()).toEqual({ printer: null, drawer: null, scanner: null });
  });
});

describe('sending the bytes', () => {
  const bytes = Buffer.from([0x1b, 0x40, 0x48, 0x69, 0x0a, 0x1d, 0x56, 0x42, 0x00]);
  let server: net.Server | null = null;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  it('LAN: the exact bytes arrive at the printer', async () => {
    const got: Buffer[] = [];
    server = net.createServer((s) => s.on('data', (c) => got.push(c)));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    await lanPrinter('127.0.0.1', port).print(bytes, '');
    await new Promise((r) => setTimeout(r, 30));
    expect(Buffer.concat(got).equals(bytes)).toBe(true);
  });

  it('LAN: a printer that cannot be reached is a PrinterError, not a crash', async () => {
    const free = net.createServer();
    await new Promise<void>((r) => free.listen(0, '127.0.0.1', r));
    const port = (free.address() as AddressInfo).port;
    await new Promise<void>((r) => free.close(() => r())); // nobody listens there now
    await expect(lanPrinter('127.0.0.1', port, 500).print(bytes, '')).rejects.toBeInstanceOf(PrinterError);
  });

  it('COM: hands the port, the speed and the exact bytes to Windows, and cleans up its file', async () => {
    let seenFile = '';
    let seenEnv: Record<string, string> = {};
    let content = Buffer.alloc(0);
    const run: PowerShellRunner = async (_script, env) => {
      seenEnv = env;
      seenFile = env.POS_FILE ?? '';
      content = readFileSync(seenFile);
      return '';
    };
    await comPrinter('COM4', 19200, run).print(bytes, '');
    expect(seenEnv.POS_PORT).toBe('COM4');
    expect(seenEnv.POS_BAUD).toBe('19200');
    expect(content.equals(bytes)).toBe(true);
    expect(() => readFileSync(seenFile)).toThrow(); // removed afterwards
  });

  it('COM: a port that cannot be opened is a PrinterError and the file is still removed', async () => {
    let file = '';
    const run: PowerShellRunner = async (_s, env) => {
      file = env.POS_FILE ?? '';
      throw new PrinterError('PRINTER_OFFLINE', 'Cannot open COM4: access denied');
    };
    await expect(comPrinter('COM4', 9600, run).print(bytes, '')).rejects.toThrow('Cannot open COM4');
    expect(() => readFileSync(file)).toThrow();
  });

  it('the configured printer follows the saved choice, and the enrolled Windows name when none is saved', async () => {
    const calls: string[] = [];
    const spooler: ReceiptPrinter = {
      async print(_b, name) {
        calls.push(`spooler:${name}`);
      },
    };
    let config: HardwareConfig = { printer: null, drawer: null, scanner: null };
    const run: PowerShellRunner = async (_s, env) => {
      calls.push(`com:${env.POS_PORT}`);
      return '';
    };
    const printer = createConfiguredPrinter({ load: () => config, spooler, run });
    await printer.print(bytes, 'POS-80'); // nothing chosen: as before
    config = { printer: { transport: 'windows', name: 'Epson TM-T20' }, drawer: null, scanner: null };
    await printer.print(bytes, 'POS-80');
    config = { printer: { transport: 'com', port: 'COM6', baudRate: 9600 }, drawer: null, scanner: null };
    await printer.print(bytes, 'POS-80'); // a change needs no restart
    expect(calls).toEqual(['spooler:POS-80', 'spooler:Epson TM-T20', 'com:COM6']);
  });

  it('the test slip is plain ASCII with a cut and no drawer pulse', () => {
    const slip = Buffer.from(testSlip('COM3 at 9600'));
    expect(slip.subarray(0, 2).equals(Buffer.from([0x1b, 0x40]))).toBe(true);
    expect(slip.includes(Buffer.from([0x1b, 0x70]))).toBe(false); // ESC p is the drawer pulse
    expect(slip.subarray(slip.length - 4).equals(Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(true);
    expect(slip.toString('ascii')).toContain('COM3 at 9600');
  });

  it('lists printers and COM ports from what Windows says, in any of its shapes', async () => {
    expect(await listWindowsPrinters(async () => '["A","B"]')).toEqual(['A', 'B']);
    expect(await listWindowsPrinters(async () => '"Only"')).toEqual(['Only']);
    expect(await listWindowsPrinters(async () => '')).toEqual([]);
    const ports = await listComPorts(async () => '[{"port":"COM10","label":"BT (COM10)"},{"port":"COM3","label":"COM3"}]');
    expect(ports.map((p) => p.port)).toEqual(['COM3', 'COM10']);
    expect(await listComPorts(async () => '{"port":"COM7","label":"USB Serial (COM7)"}')).toEqual([
      { port: 'COM7', label: 'USB Serial (COM7)' },
    ]);
  });
});

describe('the till server hardware routes (docs/19 §2, §4)', () => {
  let branch: http.Server;
  let till: TillServer;
  let tillPort = 0;
  let dir = '';
  const printed: Buffer[] = [];
  const asked: string[] = [];
  let failPrint = false;

  const call = (method: string, path: string, body?: unknown, token?: string) =>
    new Promise<{ status: number; json: Record<string, unknown>; raw: string }>((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port: tillPort,
          path,
          method,
          headers: {
            ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, json: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}, raw });
          });
        },
      );
      req.on('error', reject);
      req.end(data);
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'till-hw-routes-'));
    branch = http.createServer((req, res) => {
      if (req.url === '/api/v1/me') {
        asked.push(String(req.headers.authorization));
        const role =
          req.headers.authorization === 'Bearer admin-token'
            ? 'admin'
            : req.headers.authorization === 'Bearer cashier-token'
              ? 'cashier'
              : null;
        if (!role) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{}');
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ user: { role } }));
      }
      res.writeHead(404).end('{}');
    });
    const branchPort = await new Promise<number>((r) => branch.listen(0, '127.0.0.1', () => r((branch.address() as AddressInfo).port)));
    till = createTillServer({
      dataDir: dir,
      port: 0,
      defaultBranchServer: `http://127.0.0.1:${branchPort}`,
      connectTimeoutMs: 800,
      link: { enabled: false },
      catalog: { enabled: false },
      hardware: {
        printer: {
          async print(bytes) {
            if (failPrint) throw new PrinterError('PRINTER_OFFLINE', 'Cannot reach the network printer');
            printed.push(Buffer.from(bytes));
          },
        },
        run: async (script) => (script.includes('Get-Printer') ? '["POS-80","Other"]' : '[{"port":"COM3","label":"USB Serial (COM3)"}]'),
      },
    });
    tillPort = await till.listen('127.0.0.1');
  });
  afterAll(async () => {
    await till.close();
    await new Promise<void>((r) => {
      branch.closeAllConnections();
      branch.close(() => r());
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports "the branch server prints" until a printer is chosen', async () => {
    const r = await call('GET', '/till/hardware');
    expect(r.status).toBe(200);
    expect(r.json.printer).toBeNull();
    expect(String(r.json.description)).toContain("branch server's own printer");
  });

  it('refuses a change without a sign-in, from a cashier, and when the branch server cannot say who it is', async () => {
    expect((await call('PUT', '/till/hardware', { printer: null, drawer: null, scanner: null })).status).toBe(401);
    expect((await call('PUT', '/till/hardware', { printer: null, drawer: null, scanner: null }, 'bogus')).status).toBe(401);
    const cashier = await call('PUT', '/till/hardware', { printer: { transport: 'com', port: 'COM3' } }, 'cashier-token');
    expect(cashier.status).toBe(403);
    expect((await call('GET', '/till/hardware')).json.printer).toBeNull(); // nothing was saved
    for (const p of ['/till/hardware/printers', '/till/hardware/ports'])
      expect((await call('GET', p, undefined, 'cashier-token')).status).toBe(403);
    expect((await call('POST', '/till/hardware/test-print', {}, 'cashier-token')).status).toBe(403);
  });

  it('lets an admin list, test and save, and keeps nothing of the token', async () => {
    expect((await call('GET', '/till/hardware/printers', undefined, 'admin-token')).json.printers).toEqual(['POS-80', 'Other']);
    expect((await call('GET', '/till/hardware/ports', undefined, 'admin-token')).json.ports).toEqual([
      { port: 'COM3', label: 'USB Serial (COM3)' },
    ]);

    const bad = await call('PUT', '/till/hardware', { printer: { transport: 'lan', host: '8.8.8.8' } }, 'admin-token');
    expect(bad.status).toBe(400);
    expect(String(bad.json.detail)).toContain('shop network');

    const tested = await call('POST', '/till/hardware/test-print', { printer: { transport: 'com', port: 'COM3' } }, 'admin-token');
    expect(tested.json.ok).toBe(true);
    expect(printed.at(-1)?.toString('ascii')).toContain('COM3 at 9600');
    expect((await call('GET', '/till/hardware')).json.printer).toBeNull(); // trying is not saving

    const saved = await call('PUT', '/till/hardware', { printer: { transport: 'com', port: 'COM3', baudRate: 19200 } }, 'admin-token');
    expect(saved.status).toBe(200);
    expect((await call('GET', '/till/hardware')).json.printer).toEqual({ transport: 'com', port: 'COM3', baudRate: 19200 });
    expect(readFileSync(join(dir, 'hardware.json'), 'utf8')).not.toContain('admin-token');

    const again = await call('POST', '/till/hardware/test-print', {}, 'admin-token'); // with nothing in the form, the saved one
    expect(again.json.ok).toBe(true);
    expect(printed.at(-1)?.toString('ascii')).toContain('COM3 at 19200');
    expect((await call('PUT', '/till/hardware', { printer: null, drawer: null, scanner: null }, 'admin-token')).json.printer).toBeNull();
    expect((await call('POST', '/till/hardware/test-print', {}, 'admin-token')).status).toBe(400); // nothing to test
  });

  it('says what went wrong with a test print and still answers normally', async () => {
    failPrint = true;
    const r = await call('POST', '/till/hardware/test-print', { printer: { transport: 'lan', host: '192.168.1.9' } }, 'admin-token');
    failPrint = false;
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(false);
    expect(String(r.json.detail)).toContain('Cannot reach');
  });

  it('never repeats the token in an answer', async () => {
    for (const r of [
      await call('PUT', '/till/hardware', { printer: null, drawer: null, scanner: null }, 'admin-token'),
      await call('GET', '/till/hardware'),
    ])
      expect(r.raw).not.toContain('admin-token');
    expect(asked.length).toBeGreaterThan(0);
  });
});
