import { getAccessToken, refreshSession } from './api';

// The hardware of THIS till PC (docs/19-till-hardware.md): how the receipt printer is connected. These calls go to the till's own
// server (`/till/hardware...`), not to the branch server, and only work on the till PC itself. Changing anything needs an admin's
// sign-in, which the till's server checks with the branch server (the token is only passed along, never kept here).

export type PrinterConfig =
  | { transport: 'windows'; name: string }
  | { transport: 'com'; port: string; baudRate: number }
  | { transport: 'lan'; host: string; port: number };

export type ComPort = { port: string; label: string };
/** How the cash drawer is opened: through the printer (the usual way), or on its own COM port or network address. `pin` is the drawer connector. */
export type DrawerConfig =
  | { transport: 'printer'; pin: 2 | 5; pulseMs: number }
  | { transport: 'com'; port: string; baudRate: number; pin: 2 | 5; pulseMs: number }
  | { transport: 'lan'; host: string; port: number; pin: 2 | 5; pulseMs: number };

/**
 * A scanner that is not a keyboard: on a COM port (USB-serial, or Bluetooth paired in Windows) or on the network. A keyboard scanner (USB or
 * Bluetooth) needs no setting: it is `null` here, and the screen already listens for what it types.
 */
export type ScannerConfig = { transport: 'com'; port: string; baudRate: number } | { transport: 'lan'; host: string; port: number };

export type HardwareState = {
  printer: PrinterConfig | null;
  description: string;
  drawer: DrawerConfig | null;
  drawerDescription: string;
  scanner: ScannerConfig | null;
  scannerDescription: string;
};

export const MIN_PULSE_MS = 10;
export const MAX_PULSE_MS = 500;

export const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200] as const;

/** An answer of the till's server that was not a success. `code` is its stable word (LOCAL_ONLY, FORBIDDEN, VALIDATION...). */
export class HardwareError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string,
  ) {
    super(detail);
  }
}

// ---- the form (pure: tested without a browser)

export type Kind = 'branch' | 'windows' | 'com' | 'lan';
export type PrinterForm = { kind: Kind; windowsName: string; comPort: string; baud: string; lanHost: string; lanPort: string };

export const emptyForm = (): PrinterForm => ({ kind: 'branch', windowsName: '', comPort: '', baud: '9600', lanHost: '', lanPort: '9100' });

export function formFromPrinter(p: PrinterConfig | null): PrinterForm {
  const form = emptyForm();
  if (!p) return form;
  if (p.transport === 'windows') return { ...form, kind: 'windows', windowsName: p.name };
  if (p.transport === 'com') return { ...form, kind: 'com', comPort: p.port, baud: String(p.baudRate) };
  return { ...form, kind: 'lan', lanHost: p.host, lanPort: String(p.port) };
}

/** Private IPv4 only, like the till's server: 10.x, 172.16 to 31.x, 192.168.x. */
export function isShopAddress(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim());
  if (!m) return false;
  const [a = 0, b = 0, c = 0, d = 0] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** What the form says as a setting, or the English sentence that says what is missing (the page translates it). */
export function printerFromForm(f: PrinterForm): { ok: true; printer: PrinterConfig | null } | { ok: false; problem: string } {
  switch (f.kind) {
    case 'branch':
      return { ok: true, printer: null };
    case 'windows':
      return f.windowsName.trim()
        ? { ok: true, printer: { transport: 'windows', name: f.windowsName.trim() } }
        : { ok: false, problem: 'Choose the printer from the list' };
    case 'com': {
      if (!/^COM\d{1,2}$/.test(f.comPort)) return { ok: false, problem: 'Choose the COM port' };
      const baud = Number(f.baud);
      if (!(BAUD_RATES as readonly number[]).includes(baud)) return { ok: false, problem: 'Choose the speed' };
      return { ok: true, printer: { transport: 'com', port: f.comPort, baudRate: baud } };
    }
    case 'lan': {
      if (!isShopAddress(f.lanHost)) return { ok: false, problem: 'Type the printer address on the shop network, like 192.168.1.50' };
      const port = f.lanPort.trim() === '' ? NaN : Number(f.lanPort);
      if (!/^\d{1,5}$/.test(f.lanPort.trim()) || port < 1 || port > 65535)
        return { ok: false, problem: 'The port is a number from 1 to 65535' };
      return { ok: true, printer: { transport: 'lan', host: f.lanHost.trim(), port } };
    }
  }
}

// ---- the drawer form

export type DrawerKind = 'printer' | 'com' | 'lan';
export type DrawerForm = {
  kind: DrawerKind;
  pin: '2' | '5';
  pulse: string;
  comPort: string;
  baud: string;
  lanHost: string;
  lanPort: string;
};

/** Nothing saved shows as "through the printer" with pin 2 and 50 ms, which is exactly what the branch server's receipt does. */
export const emptyDrawerForm = (): DrawerForm => ({
  kind: 'printer',
  pin: '2',
  pulse: '50',
  comPort: '',
  baud: '9600',
  lanHost: '',
  lanPort: '9100',
});

export function formFromDrawer(d: DrawerConfig | null): DrawerForm {
  const form = emptyDrawerForm();
  if (!d) return form;
  const common = { pin: String(d.pin) as '2' | '5', pulse: String(d.pulseMs) };
  if (d.transport === 'printer') return { ...form, ...common, kind: 'printer' };
  if (d.transport === 'com') return { ...form, ...common, kind: 'com', comPort: d.port, baud: String(d.baudRate) };
  return { ...form, ...common, kind: 'lan', lanHost: d.host, lanPort: String(d.port) };
}

/** What the drawer form says as a setting, or the English sentence that says what is missing (the page translates it). */
export function drawerFromForm(f: DrawerForm): { ok: true; drawer: DrawerConfig } | { ok: false; problem: string } {
  const pulseMs = Number(f.pulse);
  if (!/^\d{1,3}$/.test(f.pulse.trim()) || pulseMs < MIN_PULSE_MS || pulseMs > MAX_PULSE_MS)
    return { ok: false, problem: 'The pulse is a whole number of milliseconds from 10 to 500' };
  const pin = f.pin === '5' ? 5 : 2;
  if (f.kind === 'printer') return { ok: true, drawer: { transport: 'printer', pin, pulseMs } };
  if (f.kind === 'com') {
    if (!/^COM\d{1,2}$/.test(f.comPort)) return { ok: false, problem: 'Choose the COM port' };
    const baudRate = Number(f.baud);
    if (!(BAUD_RATES as readonly number[]).includes(baudRate)) return { ok: false, problem: 'Choose the speed' };
    return { ok: true, drawer: { transport: 'com', port: f.comPort, baudRate, pin, pulseMs } };
  }
  if (!isShopAddress(f.lanHost)) return { ok: false, problem: 'Type the printer address on the shop network, like 192.168.1.50' };
  const port = Number(f.lanPort.trim());
  if (!/^\d{1,5}$/.test(f.lanPort.trim()) || port < 1 || port > 65535)
    return { ok: false, problem: 'The port is a number from 1 to 65535' };
  return { ok: true, drawer: { transport: 'lan', host: f.lanHost.trim(), port, pin, pulseMs } };
}

// ---- the scanner form

export type ScannerKind = 'keyboard' | 'com' | 'lan';
export type ScannerForm = { kind: ScannerKind; comPort: string; baud: string; lanHost: string; lanPort: string };

export const emptyScannerForm = (): ScannerForm => ({ kind: 'keyboard', comPort: '', baud: '9600', lanHost: '', lanPort: '' });

export function formFromScanner(s: ScannerConfig | null): ScannerForm {
  const form = emptyScannerForm();
  if (!s) return form;
  if (s.transport === 'com') return { ...form, kind: 'com', comPort: s.port, baud: String(s.baudRate) };
  return { ...form, kind: 'lan', lanHost: s.host, lanPort: String(s.port) };
}

/** What the scanner form says as a setting (`null` = a keyboard scanner), or the English sentence that says what is missing. */
export function scannerFromForm(f: ScannerForm): { ok: true; scanner: ScannerConfig | null } | { ok: false; problem: string } {
  if (f.kind === 'keyboard') return { ok: true, scanner: null };
  if (f.kind === 'com') {
    if (!/^COM\d{1,2}$/.test(f.comPort)) return { ok: false, problem: 'Choose the COM port' };
    const baudRate = Number(f.baud);
    if (!(BAUD_RATES as readonly number[]).includes(baudRate)) return { ok: false, problem: 'Choose the speed' };
    return { ok: true, scanner: { transport: 'com', port: f.comPort, baudRate } };
  }
  if (!isShopAddress(f.lanHost)) return { ok: false, problem: 'Type the scanner address on the shop network, like 192.168.1.70' };
  const port = Number(f.lanPort.trim());
  if (!/^\d{1,5}$/.test(f.lanPort.trim()) || port < 1 || port > 65535)
    return { ok: false, problem: 'The port is a number from 1 to 65535' };
  return { ok: true, scanner: { transport: 'lan', host: f.lanHost.trim(), port } };
}

// ---- the calls

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = getAccessToken();
    try {
      res = await fetch(path, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      throw new HardwareError(0, 'TILL_DOWN', 'The till program on this PC does not answer');
    }
    // The sign-in token lasts a short time: get a new one once and ask again.
    if (res.status === 401 && attempt === 0 && (await refreshSession())) continue;
    break;
  }
  if (!res) throw new HardwareError(0, 'TILL_DOWN', 'The till program on this PC does not answer');
  const json = (await res.json().catch(() => ({}))) as T & { code?: string; detail?: string };
  if (!res.ok) throw new HardwareError(res.status, json.code ?? 'ERROR', json.detail ?? `The till answered ${res.status}`);
  return json;
}

/** The saved setting; null when this app is not served by a till's own server; 'elsewhere' when it is opened away from the till PC. */
export async function getHardware(): Promise<HardwareState | null | 'elsewhere'> {
  try {
    const state = await call<HardwareState>('GET', '/till/hardware');
    return 'printer' in state ? state : null;
  } catch (e) {
    if (e instanceof HardwareError && e.code === 'LOCAL_ONLY') return 'elsewhere';
    if (e instanceof HardwareError && (e.status === 404 || e.code === 'NOT_FOUND')) return null;
    throw e;
  }
}

export const saveHardware = (printer: PrinterConfig | null) => call<HardwareState>('PUT', '/till/hardware', { printer });
export const listPrinters = () => call<{ printers: string[]; detail?: string }>('GET', '/till/hardware/printers');
export const listPorts = () => call<{ ports: ComPort[]; detail?: string }>('GET', '/till/hardware/ports');
/** Send a short test slip: to the setting in the form (not saved yet), or with `undefined` to the saved one. */
export const testPrint = (printer?: PrinterConfig) =>
  call<{ ok: boolean; detail?: string }>('POST', '/till/hardware/test-print', printer ? { printer } : {});
export const saveDrawer = (drawer: DrawerConfig | null) => call<HardwareState>('PUT', '/till/hardware', { drawer });
/** Open the drawer once: with the setting in the form (not saved yet), or with `undefined` the saved one. A drawer through the printer uses the saved printer. */
export const testDrawer = (drawer?: DrawerConfig) =>
  call<{ ok: boolean; detail?: string }>('POST', '/till/hardware/test-drawer', drawer ? { drawer } : {});

export const saveScanner = (scanner: ScannerConfig | null) => call<HardwareState>('PUT', '/till/hardware', { scanner });
/** Wait for one scan from the setting in the form (not saved yet), or with `undefined` the saved one. Takes up to about 15 seconds. */
export const testScan = (scanner?: ScannerConfig) =>
  call<{ ok: boolean; code?: string; detail?: string }>('POST', '/till/hardware/test-scan', scanner ? { scanner } : {});

// ---- the scanner feed (what the cashier screens read; no sign-in needed, this PC only)

export type ScannerInfo = {
  configured: boolean;
  /** The number of the newest scan: a screen starts listening after it, so it never replays an old one. */
  seq: number;
  state: 'off' | 'connecting' | 'connected' | 'error';
  detail: string | null;
  lastScanAt: string | null;
  description: string;
};

const jsonOk = (res: Response) => res.ok && (res.headers.get('content-type') ?? '').includes('json');

/** The scanner's state, or null when this app is not served by a till's own server (or not on the till PC): then there is nothing to read. */
export async function getScannerInfo(): Promise<ScannerInfo | null> {
  try {
    const res = await fetch('/till/scanner', { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
    if (!jsonOk(res)) return null;
    const body = (await res.json()) as Partial<ScannerInfo>;
    return typeof body.configured === 'boolean' && typeof body.seq === 'number' ? (body as ScannerInfo) : null;
  } catch {
    return null;
  }
}

/** Ask for scans after number `after`, waiting up to `waitSeconds` for one. Throws when the till program does not answer. */
export async function pollScans(
  after: number,
  waitSeconds: number,
  signal: AbortSignal,
): Promise<{ seq: number; scans: { seq: number; code: string }[] }> {
  const res = await fetch(`/till/scans?after=${after}&wait=${waitSeconds}`, {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (!jsonOk(res)) throw new Error(`The till program answered ${res.status}`);
  const body = (await res.json()) as { seq?: unknown; scans?: unknown };
  if (typeof body.seq !== 'number' || !Array.isArray(body.scans))
    throw new Error('The till program gave an answer that is not a scan list');
  return { seq: body.seq, scans: body.scans as { seq: number; code: string }[] };
}
