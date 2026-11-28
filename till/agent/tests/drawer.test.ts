import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildEscPos } from '../../shared/src/receipt';
import { createHardwareStore, describeDrawer, type HardwareConfig, HardwareConfigError, parseDrawerConfig } from '../src/hardware';
import { PrinterError, type ReceiptPrinter } from '../src/printer';
import { createTillServer, type TillServer } from '../src/tillServer';
import { createConfiguredPrinter, drawerBytes, drawerPulse, type PowerShellRunner } from '../src/transports';

// The cash drawer, slice H3 (docs/19 §3): HOW it is opened on this till PC. The server decides WHEN (the job's drawer flag, never on a
// reprint); this only changes how the pulse is sent. Nothing here touches a real printer, port or drawer.

const rec = {
  storeName: 'Test Market',
  ref: 7,
  createdAt: '2026-11-28T10:00:00.000Z',
  cashier: 'Cashier',
  items: [{ name: 'Towel', qty: '1', unitPriceLbp: 75000, totalLbp: 75000 }],
  subtotalLbp: 75000,
  totalLbp: 75000,
  rateLbpPerUsd: 90000,
  payments: [{ label: 'Cash', amountLbp: 75000 }],
  changeLbp: 0,
};
const withKick = buildEscPos(rec, { openDrawer: true });
const noKick = buildEscPos(rec, { openDrawer: false });
const PULSE_50 = [0x1b, 0x70, 0x00, 25, 50];

describe('the drawer setting', () => {
  it('pins the format of the server receipt this till rewrites: the pulse sits right after the 5 bytes of initialisation', () => {
    expect([...withKick.subarray(5, 10)]).toEqual(PULSE_50);
    expect(withKick.length).toBe(noKick.length + 5);
    expect([...noKick.subarray(5, 10)]).not.toEqual(PULSE_50);
  });

  it('accepts the three ways with their defaults and keeps only what belongs to them', () => {
    expect(parseDrawerConfig({ transport: 'printer', extra: 1 })).toEqual({ transport: 'printer', pin: 2, pulseMs: 50 });
    expect(parseDrawerConfig({ transport: 'printer', pin: 5, pulseMs: 120 })).toEqual({ transport: 'printer', pin: 5, pulseMs: 120 });
    expect(parseDrawerConfig({ transport: 'com', port: 'com4' })).toEqual({
      transport: 'com',
      port: 'COM4',
      baudRate: 9600,
      pin: 2,
      pulseMs: 50,
    });
    expect(parseDrawerConfig({ transport: 'lan', host: '10.0.0.9', port: 4000, pin: 5 })).toEqual({
      transport: 'lan',
      host: '10.0.0.9',
      port: 4000,
      pin: 5,
      pulseMs: 50,
    });
  });

  it.each([
    [{}],
    [null],
    [{ transport: 'windows', name: 'POS-80' }],
    [{ transport: 'printer', pin: 3 }],
    [{ transport: 'printer', pin: '2' }],
    [{ transport: 'printer', pulseMs: 9 }],
    [{ transport: 'printer', pulseMs: 501 }],
    [{ transport: 'printer', pulseMs: 50.5 }],
    [{ transport: 'printer', pulseMs: '50' }],
    [{ transport: 'com', port: 'COM1; calc' }],
    [{ transport: 'lan', host: '8.8.8.8' }],
  ])('refuses %j', (input) => {
    expect(() => parseDrawerConfig(input)).toThrow(HardwareConfigError);
  });

  it('describes the setting in words', () => {
    expect(describeDrawer(null)).toBe('Through the printer, as before');
    expect(describeDrawer({ transport: 'printer', pin: 5, pulseMs: 100 })).toBe('Through the printer (pin 5, 100 ms)');
    expect(describeDrawer({ transport: 'com', port: 'COM4', baudRate: 9600, pin: 2, pulseMs: 50 })).toContain('COM4 at 9600');
  });

  it('is kept beside the printer, and a damaged part does not take the other with it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'till-hw-drawer-'));
    try {
      const store = createHardwareStore(dir);
      const both: HardwareConfig = {
        printer: { transport: 'lan', host: '10.0.0.7', port: 9100 },
        drawer: { transport: 'printer', pin: 5, pulseMs: 80 },
        scanner: null,
      };
      store.save(both);
      expect(createHardwareStore(dir).load()).toEqual(both);
      writeFileSync(
        join(dir, 'hardware.json'),
        JSON.stringify({ printer: both.printer, drawer: { transport: 'lan', host: '8.8.8.8' }, scanner: null }),
      );
      expect(store.load()).toEqual({ printer: both.printer, drawer: null, scanner: null });
      writeFileSync(join(dir, 'hardware.json'), JSON.stringify({ printer: { transport: 'nope' }, drawer: both.drawer, scanner: null }));
      expect(store.load()).toEqual({ printer: null, drawer: both.drawer, scanner: null });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds the pulse: pin 2 at 50 ms is the server pulse; the pin, the length and the limits', () => {
    expect([...drawerPulse(2, 50)]).toEqual(PULSE_50);
    expect([...drawerPulse(5, 50)]).toEqual([0x1b, 0x70, 0x01, 25, 50]);
    expect([...drawerPulse(2, 120)]).toEqual([0x1b, 0x70, 0x00, 60, 120]);
    expect([...drawerPulse(2, 500)]).toEqual([0x1b, 0x70, 0x00, 250, 255]); // the pause is capped at the largest value
    expect([...drawerPulse(2, 10)]).toEqual([0x1b, 0x70, 0x00, 5, 10]);
    expect([...drawerBytes({ transport: 'com', port: 'COM4', baudRate: 9600, pin: 5, pulseMs: 50 })]).toEqual([
      0x1b, 0x40, 0x1b, 0x70, 0x01, 25, 50,
    ]);
  });
});

describe('opening it with a receipt', () => {
  type Sent = { via: string; bytes: number[] };
  let sent: Sent[] = [];
  let config: HardwareConfig = { printer: null, drawer: null, scanner: null };
  const spooler: ReceiptPrinter = {
    async print(b, name) {
      sent.push({ via: `spooler:${name}`, bytes: [...b] });
    },
  };
  const run: PowerShellRunner = async (_s, env) => {
    sent.push({ via: `com:${env.POS_PORT}`, bytes: [...readFileSync(env.POS_FILE ?? '')] });
    return '';
  };
  const make = (errors: string[] = []) =>
    createConfiguredPrinter({ load: () => config, spooler, run, onDrawerError: (m) => errors.push(m) });
  const reset = (c: HardwareConfig) => {
    sent = [];
    config = c;
  };
  const WINDOWS = { transport: 'windows', name: 'POS-80' } as const;
  const COM_DRAWER = { transport: 'com', port: 'COM9', baudRate: 9600, pin: 2, pulseMs: 50 } as const;

  it('with no drawer setting the receipt goes exactly as the server built it', async () => {
    reset({ printer: WINDOWS, drawer: null, scanner: null });
    await make().print(withKick, '', { drawer: true });
    expect(sent).toEqual([{ via: 'spooler:POS-80', bytes: [...withKick] }]);
  });

  it('through the printer: the pulse in the receipt is replaced by the chosen pin and length, and nothing else changes', async () => {
    reset({ printer: WINDOWS, drawer: { transport: 'printer', pin: 5, pulseMs: 120 }, scanner: null });
    await make().print(withKick, '', { drawer: true });
    expect(sent).toHaveLength(1);
    const got = sent[0]!.bytes;
    expect(got.slice(5, 10)).toEqual([0x1b, 0x70, 0x01, 60, 120]);
    expect([...got.slice(0, 5), ...got.slice(10)]).toEqual([...withKick.subarray(0, 5), ...withKick.subarray(10)]);
  });

  it('never opens the drawer for a print the server did not allow (a reprint), whatever the setting says', async () => {
    reset({ printer: WINDOWS, drawer: COM_DRAWER, scanner: null });
    await make().print(noKick, '', { drawer: false });
    await make().print(noKick, ''); // no option at all
    expect(sent.map((s) => s.via)).toEqual(['spooler:POS-80', 'spooler:POS-80']);
    expect(sent.every((s) => s.bytes.join() === [...noKick].join())).toBe(true);
  });

  it('on its own COM port: the receipt goes without the pulse, then the pulse goes to the drawer', async () => {
    reset({ printer: WINDOWS, drawer: COM_DRAWER, scanner: null });
    await make().print(withKick, '', { drawer: true });
    expect(sent.map((s) => s.via)).toEqual(['spooler:POS-80', 'com:COM9']);
    expect(sent[0]!.bytes).toEqual([...noKick]); // the printer is not asked to pulse as well
    expect(sent[1]!.bytes).toEqual([0x1b, 0x40, ...PULSE_50]);
  });

  it('on the network: the pulse goes to the address, after the receipt', async () => {
    const got: Buffer[] = [];
    const box = net.createServer((s) => s.on('data', (c) => got.push(c)));
    await new Promise<void>((r) => box.listen(0, '127.0.0.1', r));
    try {
      reset({
        printer: WINDOWS,
        drawer: { transport: 'lan', host: '127.0.0.1', port: (box.address() as AddressInfo).port, pin: 5, pulseMs: 50 },
        scanner: null,
      });
      await make().print(withKick, '', { drawer: true });
      await new Promise((r) => setTimeout(r, 30));
      expect(sent.map((s) => s.via)).toEqual(['spooler:POS-80']);
      expect([...Buffer.concat(got)]).toEqual([0x1b, 0x40, 0x1b, 0x70, 0x01, 25, 50]);
    } finally {
      await new Promise<void>((r) => box.close(() => r()));
    }
  });

  it('a drawer that does not open never fails the receipt: it is reported on its own', async () => {
    const errors: string[] = [];
    reset({ printer: WINDOWS, drawer: COM_DRAWER, scanner: null });
    const failing: PowerShellRunner = async () => {
      throw new PrinterError('PRINTER_OFFLINE', 'Cannot open COM9: access denied');
    };
    const printer = createConfiguredPrinter({ load: () => config, spooler, run: failing, onDrawerError: (m) => errors.push(m) });
    await expect(printer.print(withKick, '', { drawer: true })).resolves.toBeUndefined();
    expect(sent.map((s) => s.via)).toEqual(['spooler:POS-80']); // the receipt did print
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('receipt printed but the cash drawer did not open');
    expect(errors[0]).toContain('COM9');
  });

  it('a receipt that failed to print does not pulse the drawer', async () => {
    reset({ printer: WINDOWS, drawer: COM_DRAWER, scanner: null });
    const broken: ReceiptPrinter = {
      async print() {
        throw new PrinterError('PRINTER_OFFLINE', 'no paper');
      },
    };
    const printer = createConfiguredPrinter({ load: () => config, spooler: broken, run });
    await expect(printer.print(withKick, '', { drawer: true })).rejects.toThrow('no paper');
    expect(sent).toEqual([]);
  });
});

describe('the till server drawer routes', () => {
  let branch: http.Server;
  let till: TillServer;
  let tillPort = 0;
  let dir = '';
  const pulses: number[][] = [];
  let failPulse = false;

  const call = (method: string, path: string, body?: unknown, token = 'admin-token') =>
    new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port: tillPort,
          path,
          method,
          headers: {
            authorization: `Bearer ${token}`,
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
    dir = mkdtempSync(join(tmpdir(), 'till-drawer-routes-'));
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
      hardware: {
        printer: {
          async print(bytes) {
            if (failPulse) throw new PrinterError('PRINTER_OFFLINE', 'Cannot open COM9');
            pulses.push([...bytes]);
          },
        },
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

  it('shows no drawer setting until one is saved', async () => {
    const r = await call('GET', '/till/hardware');
    expect(r.json.drawer).toBeNull();
    expect(r.json.drawerDescription).toBe('Through the printer, as before');
  });

  it('saves the drawer and the printer apart: one never changes the other', async () => {
    const printer = { transport: 'lan', host: '192.168.1.50', port: 9100 };
    expect((await call('PUT', '/till/hardware', { printer })).status).toBe(200);
    const saved = await call('PUT', '/till/hardware', { drawer: { transport: 'printer', pin: 5, pulseMs: 80 }, scanner: null });
    expect(saved.status).toBe(200);
    expect(saved.json.printer).toEqual(printer); // the printer is still there
    expect(saved.json.drawer).toEqual({ transport: 'printer', pin: 5, pulseMs: 80 });
    const again = await call('PUT', '/till/hardware', { printer: null });
    expect(again.json.drawer).toEqual({ transport: 'printer', pin: 5, pulseMs: 80 }); // and the drawer is still there
    expect((await call('PUT', '/till/hardware', {})).status).toBe(400); // nothing to save
    expect((await call('PUT', '/till/hardware', { drawer: { transport: 'printer', pin: 7 }, scanner: null })).status).toBe(400);
    expect((await call('GET', '/till/hardware')).json.drawer).toEqual({ transport: 'printer', pin: 5, pulseMs: 80 });
    expect((await call('PUT', '/till/hardware', { drawer: null, scanner: null })).json.drawer).toBeNull();
  });

  it('needs an admin to change or test the drawer', async () => {
    expect((await call('PUT', '/till/hardware', { drawer: null, scanner: null }, 'cashier-token')).status).toBe(403);
    expect((await call('POST', '/till/hardware/test-drawer', {}, 'cashier-token')).status).toBe(403);
    expect(pulses).toEqual([]);
  });

  it('tests the drawer in the form before it is saved, and says what is missing', async () => {
    expect((await call('POST', '/till/hardware/test-drawer', {})).json.code).toBe('NO_DRAWER');
    // through the printer, with no printer on this PC: there is nothing to open it through
    expect(
      (await call('POST', '/till/hardware/test-drawer', { drawer: { transport: 'printer', pin: 2, pulseMs: 50 }, scanner: null })).json
        .code,
    ).toBe('NO_PRINTER');
    const form = { drawer: { transport: 'com', port: 'COM9' }, printer: null };
    const r = await call('POST', '/till/hardware/test-drawer', form);
    expect(r.json.ok).toBe(true);
    expect(pulses.at(-1)).toEqual([0x1b, 0x40, ...PULSE_50]);
    const withPrinter = await call('POST', '/till/hardware/test-drawer', {
      drawer: { transport: 'printer', pin: 5, pulseMs: 100 },
      printer: { transport: 'windows', name: 'POS-80' },
    });
    expect(withPrinter.json.ok).toBe(true);
    expect(pulses.at(-1)).toEqual([0x1b, 0x40, 0x1b, 0x70, 0x01, 50, 100]);
    expect((await call('GET', '/till/hardware')).json.drawer).toBeNull(); // trying is not saving
    expect(
      (await call('POST', '/till/hardware/test-drawer', { drawer: { transport: 'lan', host: '8.8.8.8' }, scanner: null })).status,
    ).toBe(400);
  });

  it('answers normally when the drawer does not open, with the reason', async () => {
    failPulse = true;
    const r = await call('POST', '/till/hardware/test-drawer', { drawer: { transport: 'com', port: 'COM9' }, scanner: null });
    failPulse = false;
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(false);
    expect(String(r.json.detail)).toContain('Cannot open COM9');
  });
});
