import { getAccessToken, refreshSession } from './api';

// The hardware of THIS till PC (docs/19-till-hardware.md): how the receipt printer is connected. These calls go to the till's own
// server (`/till/hardware...`), not to the branch server, and only work on the till PC itself. Changing anything needs an admin's
// sign-in, which the till's server checks with the branch server (the token is only passed along, never kept here).

export type PrinterConfig =
  | { transport: 'windows'; name: string }
  | { transport: 'com'; port: string; baudRate: number }
  | { transport: 'lan'; host: string; port: number };

export type ComPort = { port: string; label: string };
export type HardwareState = { printer: PrinterConfig | null; description: string };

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
