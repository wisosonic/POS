import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { createHardwareStore, describeDrawer, describePrinter, describeScanner } from './hardware';
import { listComPorts, listWindowsPrinters, type PowerShellRunner } from './transports';

// Is the hardware of THIS till PC ready for opening day? (docs/19-till-hardware.md §10, docs/07-operations.md "Hardware on a till PC".)
// Read-only: it reads `hardware.json`, asks Windows which printers and COM ports exist, and tries to open a network connection to
// a network device (closing it at once, sending nothing). It never prints, never pulses a drawer and never reads a scanner: those are the
// test buttons on the Hardware page. FAIL = a device is set but cannot be found, so do not open the shop like this. WARN = works, but
// you should know. It never prints a secret.

export type CheckLevel = 'PASS' | 'WARN' | 'FAIL';
export type CheckResult = { level: CheckLevel; what: string; detail: string };

/** Does anything answer on this address? Opens a connection and closes it again; sends nothing. */
export const canReach = (host: string, port: number, timeoutMs = 3_000): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('error', () => done(false));
    socket.once('connect', () => done(true));
  });

export async function checkHardware(opts: {
  /** The till's data folder (holds `hardware.json`). */
  dir: string;
  /** The print agent's file (`agent.json`): is this PC enrolled as a print agent? */
  agentConfig?: string;
  run?: PowerShellRunner;
  reach?: (host: string, port: number) => Promise<boolean>;
}): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const add = (level: CheckLevel, what: string, detail = '') => out.push({ level, what, detail });
  const reach = opts.reach ?? canReach;
  const file = join(opts.dir, 'hardware.json');

  // ---- the file
  if (!existsSync(file)) {
    add('PASS', 'no hardware is set on this PC', 'the till works as before: the branch server prints, a keyboard scanner needs nothing');
  } else {
    try {
      JSON.parse(readFileSync(file, 'utf8'));
      add('PASS', 'the hardware file is readable', file);
    } catch {
      add(
        'WARN',
        'the hardware file is readable',
        `${file} is damaged and is ignored (as if nothing were set): set the hardware again on the Hardware page`,
      );
    }
  }
  const { printer, drawer, scanner } = createHardwareStore(opts.dir).load();

  // What this PC has. Only asked when something needs it.
  let printers: string[] | null = null;
  let ports: { port: string; label: string }[] | null = null;
  let lookupProblem = '';
  try {
    if (printer?.transport === 'windows') printers = await listWindowsPrinters(opts.run);
    if (printer?.transport === 'com' || drawer?.transport === 'com' || scanner?.transport === 'com') ports = await listComPorts(opts.run);
  } catch (e) {
    lookupProblem = e instanceof Error ? e.message : String(e);
  }
  const portCheck = (what: string, port: string) => {
    if (!ports) return add('WARN', what, `could not ask Windows for the COM ports (${lookupProblem || 'unknown'})`);
    const found = ports.find((p) => p.port === port);
    if (found) return add('PASS', what, `${port}: ${found.label}`);
    add(
      'FAIL',
      what,
      `this PC has no ${port} (it has ${ports.map((p) => p.port).join(', ') || 'no COM ports'}): is it plugged in or paired in Windows? the number changes when a device is plugged into another socket`,
    );
  };
  const lanCheck = async (what: string, host: string, port: number) => {
    if (await reach(host, port)) add('PASS', what, `${host}:${port} answers`);
    else
      add(
        'FAIL',
        what,
        `nothing answers at ${host}:${port}: is it on, on the same shop network, and is that the address on its self-test slip?`,
      );
  };

  // ---- the printer
  if (!printer) add('PASS', 'the receipt printer', `${describePrinter(null)} (or the Windows name the print agent was enrolled with)`);
  else if (printer.transport === 'windows') {
    if (!printers)
      add('WARN', `the printer ${describePrinter(printer)}`, `could not ask Windows for the printers (${lookupProblem || 'unknown'})`);
    else if (printers.includes(printer.name)) add('PASS', `Windows has a printer called "${printer.name}"`, '');
    else
      add(
        'FAIL',
        `Windows has a printer called "${printer.name}"`,
        `installed printers: ${printers.join(', ') || 'none'}. Install it for all users, or choose another on the Hardware page`,
      );
  } else if (printer.transport === 'com') portCheck(`the printer's COM port (${describePrinter(printer)})`, printer.port);
  else await lanCheck(`the network printer (${describePrinter(printer)})`, printer.host, printer.port);

  // ---- the drawer
  if (!drawer) add('PASS', 'the cash drawer', describeDrawer(null));
  else if (drawer.transport === 'printer') {
    add('PASS', 'the cash drawer', describeDrawer(drawer));
    if (!printer)
      add(
        'WARN',
        'the drawer setting is used',
        "only by receipts this PC's print agent prints: with no printer chosen here, the branch server's own printer and pulse are used",
      );
  } else if (drawer.transport === 'com') {
    portCheck(`the drawer's COM port (${describeDrawer(drawer)})`, drawer.port);
    if (printer?.transport === 'com' && printer.port === drawer.port)
      add('FAIL', 'the drawer and the printer use different COM ports', `both use ${drawer.port}: a COM port has one user`);
  } else await lanCheck(`the network drawer (${describeDrawer(drawer)})`, drawer.host, drawer.port);

  // ---- the scanner
  if (!scanner)
    add('PASS', 'the barcode scanner', `${describeScanner(null)}: click Test scan on the Hardware page and scan once to be sure`);
  else if (scanner.transport === 'com') {
    portCheck(`the scanner's COM port (${describeScanner(scanner)})`, scanner.port);
    const clash = [
      printer?.transport === 'com' && printer.port === scanner.port ? 'the printer' : '',
      drawer?.transport === 'com' && drawer.port === scanner.port ? 'the drawer' : '',
    ].filter(Boolean);
    if (clash.length)
      add('FAIL', 'the scanner has its own COM port', `${scanner.port} is also used by ${clash.join(' and ')}: a COM port has one user`);
  } else await lanCheck(`the network scanner (${describeScanner(scanner)})`, scanner.host, scanner.port);

  // ---- the print agent
  if (opts.agentConfig) {
    if (existsSync(opts.agentConfig)) add('PASS', 'this PC is enrolled as a print agent', opts.agentConfig);
    else
      add(
        'WARN',
        'this PC is enrolled as a print agent',
        `no agent file at ${opts.agentConfig}: only needed when the receipt printer is on this PC and the branch server is another PC`,
      );
  }
  return out;
}
