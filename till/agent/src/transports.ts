import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HardwareConfig, PrinterConfig } from './hardware';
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
}): ReceiptPrinter {
  const spooler = opts.spooler ?? windowsSpoolerPrinter;
  return {
    print(bytes, fallbackName) {
      return printerFor(opts.load().printer, fallbackName, spooler, opts.run).print(bytes, fallbackName);
    },
  };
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
