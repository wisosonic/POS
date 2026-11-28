import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The hardware settings of THIS till PC (docs/19-till-hardware.md): how the receipt printer is connected. They are kept in
// `hardware.json` in the till's data folder, per till (the hardware is plugged into one PC), and are only ever written by an admin.
// A till with no file (or `printer: null`) behaves exactly as before: the branch server prints through its own printer name.
// No secret is kept here. Nothing in this file reaches the branch server.

export type PrinterConfig =
  /** A printer installed in Windows (most USB printers): sent raw through the print spooler, by its queue name. */
  | { transport: 'windows'; name: string }
  /** A serial printer: a COM port (USB-serial, or a Bluetooth printer after it was paired in Windows, which gives it a COM port). */
  | { transport: 'com'; port: string; baudRate: number }
  /** A network printer: raw bytes to a TCP port (9100 by default). */
  | { transport: 'lan'; host: string; port: number };

/**
 * How the cash drawer is opened. The server decides WHEN (the first print of a sale that took cash, never a reprint); this is only how.
 * The pulse is the ESC/POS command `ESC p pin on off`: `pin` is the printer's drawer connector (2 or 5), `pulseMs` how long it is driven.
 */
export type DrawerConfig =
  /** The drawer is plugged into the printer (the usual way): the pulse goes out with the receipt, through the printer's own connection. */
  | { transport: 'printer'; pin: 2 | 5; pulseMs: number }
  /** A drawer with its own serial connection (a COM port). */
  | { transport: 'com'; port: string; baudRate: number; pin: 2 | 5; pulseMs: number }
  /** A drawer on the network (a relay or print-server box). */
  | { transport: 'lan'; host: string; port: number; pin: 2 | 5; pulseMs: number };

/**
 * How the barcode scanner is read. A keyboard scanner (USB or Bluetooth, the usual kind) needs no setting at all: it types the code like a
 * keyboard and the screen already listens for that. A scanner that talks over a COM port (USB-serial, or Bluetooth paired in Windows) or
 * over the network is read HERE, by the till's own server, and the codes reach the screen through its scan feed.
 */
export type ScannerConfig =
  | { transport: 'com'; port: string; baudRate: number }
  /** The scanner (or its network adapter) listens on this address and the till connects to it. */
  | { transport: 'lan'; host: string; port: number };

export type HardwareConfig = { printer: PrinterConfig | null; drawer: DrawerConfig | null; scanner: ScannerConfig | null };

export const DEFAULT_PULSE_MS = 50;
export const MIN_PULSE_MS = 10;
export const MAX_PULSE_MS = 500;

export const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200] as const;
export const DEFAULT_BAUD = 9600;
export const DEFAULT_LAN_PORT = 9100;

/** A setting a person typed that cannot be used; the message is shown to them as written. */
export class HardwareConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HardwareConfigError';
  }
}

/** Private IPv4 only (10.x, 172.16 to 31.x, 192.168.x): the page must not be a way to reach other networks. */
export function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a = 0, b = 0, c = 0, d = 0] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Check what a person chose and turn it into the exact setting that is saved (nothing else gets through). */
export function parsePrinterConfig(input: unknown): PrinterConfig {
  if (!isRecord(input)) throw new HardwareConfigError('Choose how the printer is connected');
  switch (input.transport) {
    case 'windows': {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      // eslint-disable-next-line no-control-regex -- a control character in a queue name is never right
      if (!name || name.length > 200 || /[\u0000-\u001f]/.test(name)) throw new HardwareConfigError('Choose the printer from the list');
      return { transport: 'windows', name };
    }
    case 'com': {
      const port = typeof input.port === 'string' ? input.port.trim().toUpperCase() : '';
      const n = /^COM(\d{1,2})$/.exec(port);
      if (!n || Number(n[1]) < 1) throw new HardwareConfigError('The port must be COM1 to COM99');
      const baud = input.baudRate === undefined ? DEFAULT_BAUD : input.baudRate;
      if (typeof baud !== 'number' || !(BAUD_RATES as readonly number[]).includes(baud))
        throw new HardwareConfigError(`The speed must be one of ${BAUD_RATES.join(', ')}`);
      return { transport: 'com', port: `COM${Number(n[1])}`, baudRate: baud };
    }
    case 'lan': {
      const host = typeof input.host === 'string' ? input.host.trim() : '';
      if (!isPrivateIPv4(host))
        throw new HardwareConfigError(
          'The address must be a shop network address such as 192.168.1.50 (10.x, 172.16 to 31.x or 192.168.x)',
        );
      const port = input.port === undefined ? DEFAULT_LAN_PORT : input.port;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
        throw new HardwareConfigError('The port must be a whole number from 1 to 65535');
      return { transport: 'lan', host, port };
    }
    default:
      throw new HardwareConfigError('Choose how the printer is connected: a Windows printer, a COM port or the network');
  }
}

/** Words for a person: what the printer setting is, without technical names. */
export function describePrinter(p: PrinterConfig | null): string {
  if (!p) return "The branch server's own printer";
  if (p.transport === 'windows') return `Windows printer "${p.name}"`;
  if (p.transport === 'com') return `${p.port} at ${p.baudRate}`;
  return `Network printer ${p.host}:${p.port}`;
}

/** Check how the drawer was chosen to open (nothing else gets through). */
export function parseDrawerConfig(input: unknown): DrawerConfig {
  if (!isRecord(input)) throw new HardwareConfigError('Choose how the drawer is opened');
  const pin = input.pin === undefined ? 2 : input.pin;
  if (pin !== 2 && pin !== 5) throw new HardwareConfigError('The drawer connector is pin 2 or pin 5');
  const pulseMs = input.pulseMs === undefined ? DEFAULT_PULSE_MS : input.pulseMs;
  if (typeof pulseMs !== 'number' || !Number.isInteger(pulseMs) || pulseMs < MIN_PULSE_MS || pulseMs > MAX_PULSE_MS)
    throw new HardwareConfigError(`The pulse is a whole number of milliseconds from ${MIN_PULSE_MS} to ${MAX_PULSE_MS}`);
  if (input.transport === 'printer') return { transport: 'printer', pin, pulseMs };
  if (input.transport === 'com' || input.transport === 'lan') {
    const link = parsePrinterConfig(input); // the same port, speed and address rules as a printer
    if (link.transport === 'com') return { ...link, pin, pulseMs };
    if (link.transport === 'lan') return { ...link, pin, pulseMs };
  }
  throw new HardwareConfigError('Choose how the drawer is opened: through the printer, a COM port or the network');
}

/** Words for a person: what the drawer setting is. */
export function describeDrawer(d: DrawerConfig | null): string {
  if (!d) return 'Through the printer, as before';
  const how = `pin ${d.pin}, ${d.pulseMs} ms`;
  if (d.transport === 'printer') return `Through the printer (${how})`;
  if (d.transport === 'com') return `${d.port} at ${d.baudRate} (${how})`;
  return `Network ${d.host}:${d.port} (${how})`;
}

/** Check how a scanner that is not a keyboard was chosen (a COM port or a network address: the same rules as a printer's). */
export function parseScannerConfig(input: unknown): ScannerConfig {
  if (isRecord(input) && (input.transport === 'com' || input.transport === 'lan')) {
    const link = parsePrinterConfig(input);
    if (link.transport === 'com' || link.transport === 'lan') return link;
  }
  throw new HardwareConfigError('Choose how the scanner is connected: a COM port or the network (a keyboard scanner needs nothing)');
}

/** Words for a person: what the scanner setting is. */
export function describeScanner(s: ScannerConfig | null): string {
  if (!s) return 'Keyboard scanner (nothing to set up)';
  return s.transport === 'com' ? `${s.port} at ${s.baudRate}` : `Network ${s.host}:${s.port}`;
}

export type HardwareStore = {
  /** The saved settings; a missing or damaged file is "nothing set" (the till then works as before). */
  load(): HardwareConfig;
  save(config: HardwareConfig): void;
};

/** A saved part that is damaged or hand-edited is "not set" without taking the other part with it. */
function tryParse<T>(raw: unknown, parse: (v: unknown) => T): T | null {
  if (!raw) return null;
  try {
    return parse(raw);
  } catch {
    return null;
  }
}

export function createHardwareStore(dir: string): HardwareStore {
  const file = join(dir, 'hardware.json');
  return {
    load() {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        // Whatever is in the file is checked again: a hand-edited or damaged file must never reach the printer code.
        if (isRecord(raw))
          return {
            printer: tryParse(raw.printer, parsePrinterConfig),
            drawer: tryParse(raw.drawer, parseDrawerConfig),
            scanner: tryParse(raw.scanner, parseScannerConfig),
          };
      } catch {
        /* no file, or a damaged one: nothing is set */
      }
      return { printer: null, drawer: null, scanner: null };
    },
    save(config) {
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ printer: config.printer, drawer: config.drawer, scanner: config.scanner }, null, 2));
      renameSync(tmp, file); // never leave a half-written file
    },
  };
}
