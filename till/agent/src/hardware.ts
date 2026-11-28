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

export type HardwareConfig = { printer: PrinterConfig | null };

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

export type HardwareStore = {
  /** The saved settings; a missing or damaged file is "nothing set" (the till then works as before). */
  load(): HardwareConfig;
  save(config: HardwareConfig): void;
};

export function createHardwareStore(dir: string): HardwareStore {
  const file = join(dir, 'hardware.json');
  return {
    load() {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        // Whatever is in the file is checked again: a hand-edited or damaged file must never reach the printer code.
        if (isRecord(raw) && raw.printer) return { printer: parsePrinterConfig(raw.printer) };
      } catch {
        /* no file, or a damaged one: nothing is set */
      }
      return { printer: null };
    },
    save(config) {
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ printer: config.printer }, null, 2));
      renameSync(tmp, file); // never leave a half-written file
    },
  };
}
