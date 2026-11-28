import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DrawerConfig, HardwareConfig, PrinterConfig } from './hardware';
import { PrinterError, type ReceiptPrinter, windowsSpoolerPrinter } from './printer';

// The ways a receipt reaches the printer on this till PC (docs/19-till-hardware.md): a Windows printer queue (printer.ts), a COM port
// and the network. Each takes the bytes the branch server built and sends them as they are; none of them decides anything. A failure
// is a PrinterError and never affects a sale, which is already saved. COM ports use Windows' own serial support through PowerShell
// (like the spooler printing), so this adds no program to install.

/** Runs a PowerShell script with some values in its environment and gives back what it printed. Replaced in tests. */
export type PowerShellRunner = (script: string, env: Record<string, string>, timeoutMs?: number) => Promise<string>;

export const runPowerShell: PowerShellRunner = (script, env, timeoutMs = 15_000) =>
  new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new PrinterError('PRINTER_UNSUPPORTED', 'This needs Windows'));
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { env: { ...process.env, ...env }, timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(String(stdout));
        const detail =
          String(stderr || err.message)
            .split('\n')
            .find((l) => l.trim()) ?? 'unknown error';
        reject(new PrinterError('PRINTER_OFFLINE', detail.trim()));
      },
    );
  });

const COM_SCRIPT = `
$ErrorActionPreference = 'Stop'
$p = New-Object System.IO.Ports.SerialPort $env:POS_PORT, ([int]$env:POS_BAUD), 'None', 8, 'One'
$p.WriteTimeout = 5000
try { $p.Open() } catch { throw ('Cannot open ' + $env:POS_PORT + ': ' + $_.Exception.Message) }
try {
  $b = [System.IO.File]::ReadAllBytes($env:POS_FILE)
  $p.Write($b, 0, $b.Length)
  $waited = 0
  while ($p.BytesToWrite -gt 0 -and $waited -lt 100) { Start-Sleep -Milliseconds 50; $waited++ }
} finally { $p.Close() }
`;

/** Raw bytes to a serial port (a COM port: a USB-serial printer, or a Bluetooth one paired in Windows). */
export function comPrinter(port: string, baudRate: number, run: PowerShellRunner = runPowerShell): ReceiptPrinter {
  return {
    async print(bytes) {
      const dir = mkdtempSync(join(tmpdir(), 'pos-com-'));
      const file = join(dir, 'receipt.bin');
      writeFileSync(file, bytes);
      try {
        await run(COM_SCRIPT, { POS_PORT: port, POS_BAUD: String(baudRate), POS_FILE: file });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Raw bytes to a network printer (TCP, usually port 9100). Gives up if it cannot connect in `timeoutMs`. */
export function lanPrinter(host: string, port: number, timeoutMs = 5_000): ReceiptPrinter {
  return {
    print(bytes) {
      return new Promise<void>((resolve, reject) => {
        const socket = net.connect({ host, port });
        let settled = false;
        const fail = (why: string) => {
          if (settled) return;
          settled = true;
          socket.destroy();
          reject(new PrinterError('PRINTER_OFFLINE', `Cannot reach the network printer at ${host}:${port} (${why})`));
        };
        socket.setTimeout(timeoutMs, () => fail('no answer'));
        socket.once('error', (e: NodeJS.ErrnoException) => fail(e.code ?? e.message));
        socket.once('connect', () => {
          socket.write(bytes, (err) => {
            if (err) return fail(err.message);
            socket.end(() => {
              if (settled) return;
              settled = true;
              resolve();
            });
          });
        });
      });
    },
  };
}

/**
 * The printer this till uses: what the admin chose on the Hardware page, read again for every receipt (so a change needs no restart),
 * or, when nothing is chosen, the Windows printer name the agent was enrolled with. `spooler` and `run` are replaced in tests.
 */
export function createConfiguredPrinter(opts: {
  load: () => HardwareConfig;
  spooler?: ReceiptPrinter;
  run?: PowerShellRunner;
  /** Called when the receipt printed but a separate drawer did not open (the receipt is never failed for it). */
  onDrawerError?: (message: string) => void;
}): ReceiptPrinter {
  const spooler = opts.spooler ?? windowsSpoolerPrinter;
  return {
    async print(bytes, fallbackName, printOptions) {
      const { printer, drawer } = opts.load();
      let out: Uint8Array = bytes;
      let pulseSeparately = false;
      // The server decided this print may open the drawer (printOptions.drawer) and built the pulse into the receipt. This till's own
      // drawer setting says HOW: through the printer with the chosen pin and length, or on its own connection after the receipt.
      if (drawer && printOptions?.drawer === true) {
        if (drawer.transport === 'printer') {
          if (hasServerKick(bytes)) out = replaceServerKick(bytes, drawerPulse(drawer.pin, drawer.pulseMs));
        } else {
          if (hasServerKick(bytes)) out = replaceServerKick(bytes, new Uint8Array());
          pulseSeparately = true;
        }
      }
      await printerFor(printer, fallbackName, spooler, opts.run).print(out, fallbackName);
      if (pulseSeparately && drawer && drawer.transport !== 'printer') {
        try {
          await drawerSender(drawer, printer, fallbackName, spooler, opts.run).print(drawerBytes(drawer), fallbackName);
        } catch (e) {
          opts.onDrawerError?.(`The receipt printed but the cash drawer did not open: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
  };
}

// ---- the cash drawer (docs/19 §3)

const ESC = 0x1b;
/** What the branch server puts in a receipt that may open the drawer: `ESC p 0 25 50` (pin 2, 50 ms), straight after the 5 bytes of initialisation. */
const SERVER_KICK = [ESC, 0x70, 0x00, 25, 50];
const SERVER_KICK_AT = 5;

/** The ESC/POS drawer pulse: `ESC p pin on off` (the times are in units of 2 ms; the pause is twice the pulse). */
export function drawerPulse(pin: 2 | 5, pulseMs: number): Uint8Array {
  const on = Math.min(255, Math.max(1, Math.round(pulseMs / 2)));
  return Uint8Array.from([ESC, 0x70, pin === 5 ? 1 : 0, on, Math.min(255, on * 2)]);
}

/** What goes to a drawer on its own connection (or to the printer to test the drawer): initialise, then the pulse. */
export const drawerBytes = (drawer: DrawerConfig): Uint8Array => Uint8Array.from([ESC, 0x40, ...drawerPulse(drawer.pin, drawer.pulseMs)]);

function hasServerKick(bytes: Uint8Array): boolean {
  return bytes.length >= SERVER_KICK_AT + SERVER_KICK.length && SERVER_KICK.every((b, i) => bytes[SERVER_KICK_AT + i] === b);
}

function replaceServerKick(bytes: Uint8Array, replacement: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length - SERVER_KICK.length + replacement.length);
  out.set(bytes.subarray(0, SERVER_KICK_AT), 0);
  out.set(replacement, SERVER_KICK_AT);
  out.set(bytes.subarray(SERVER_KICK_AT + SERVER_KICK.length), SERVER_KICK_AT + replacement.length);
  return out;
}

/** Where a drawer pulse is sent: through the printer's own connection, or the drawer's own COM port or network address. */
export function drawerSender(
  drawer: DrawerConfig,
  printer: PrinterConfig | null,
  fallbackName: string,
  spooler: ReceiptPrinter = windowsSpoolerPrinter,
  run?: PowerShellRunner,
): ReceiptPrinter {
  if (drawer.transport === 'printer') return printerFor(printer, fallbackName, spooler, run);
  if (drawer.transport === 'com') return comPrinter(drawer.port, drawer.baudRate, run);
  return lanPrinter(drawer.host, drawer.port);
}

export function printerFor(
  config: PrinterConfig | null,
  fallbackName: string,
  spooler: ReceiptPrinter = windowsSpoolerPrinter,
  run?: PowerShellRunner,
): ReceiptPrinter {
  if (!config) return { print: (bytes) => spooler.print(bytes, fallbackName) };
  if (config.transport === 'windows') return { print: (bytes) => spooler.print(bytes, config.name) };
  if (config.transport === 'com') return comPrinter(config.port, config.baudRate, run);
  return lanPrinter(config.host, config.port);
}

/** A short slip to prove the connection (ASCII, with a cut). It has no drawer pulse: the drawer has its own test. */
export function testSlip(label: string): Uint8Array {
  const ESC = 0x1b;
  const GS = 0x1d;
  const text = `\nPOS TEST PRINT\n--------------------------------\n${label}\nIf you can read this, the printer works.\n\n\n\n`;
  return Buffer.concat([Buffer.from([ESC, 0x40]), Buffer.from(text, 'ascii'), Buffer.from([GS, 0x56, 0x42, 0x00])]);
}

const asArray = (raw: string): unknown[] => {
  const text = raw.trim();
  if (!text) return [];
  const parsed = JSON.parse(text) as unknown;
  return Array.isArray(parsed) ? parsed : [parsed];
};

/** The printers installed in Windows on this PC, by queue name. */
export async function listWindowsPrinters(run: PowerShellRunner = runPowerShell): Promise<string[]> {
  const out = await run(`ConvertTo-Json -InputObject @(Get-Printer | ForEach-Object { $_.Name }) -Compress`, {});
  return asArray(out).filter((n): n is string => typeof n === 'string');
}

export type ComPort = { port: string; label: string };

/** The COM ports on this PC, with the device's name where Windows knows it (a Bluetooth pairing shows up here too). */
export async function listComPorts(run: PowerShellRunner = runPowerShell): Promise<ComPort[]> {
  const out = await run(
    `$names = [System.IO.Ports.SerialPort]::GetPortNames()
$pnp = @{}
Get-CimInstance Win32_PnPEntity -Filter "Name like '%(COM%'" | ForEach-Object { if ($_.Name -match '\\((COM\\d+)\\)') { $pnp[$matches[1]] = $_.Name } }
ConvertTo-Json -InputObject @($names | ForEach-Object { [pscustomobject]@{ port = $_; label = $(if ($pnp[$_]) { $pnp[$_] } else { $_ }) } }) -Compress`,
    {},
  );
  const ports = asArray(out)
    .filter((p): p is ComPort => typeof p === 'object' && p !== null && typeof (p as ComPort).port === 'string')
    .map((p) => ({ port: p.port, label: typeof p.label === 'string' ? p.label : p.port }));
  return ports.sort((a, b) => Number(a.port.slice(3)) - Number(b.port.slice(3)));
}
