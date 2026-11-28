import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canReach, checkHardware, type CheckResult } from '../src/check';
import { createHardwareStore, type HardwareConfig } from '../src/hardware';
import type { PowerShellRunner } from '../src/transports';

// The read-only check of a till PC's hardware (docs/19 §10): it reads the settings and asks Windows and the network what exists. It never
// prints, never pulses a drawer and never reads a scanner. Nothing here touches a real device.

let dir = '';
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'till-check-'))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What Windows says: these printers and these COM ports. */
const windows: PowerShellRunner = async (script) =>
  script.includes('Get-Printer')
    ? '["POS-80","Microsoft Print to PDF"]'
    : '[{"port":"COM3","label":"USB Serial (COM3)"},{"port":"COM6","label":"Standard Serial over Bluetooth link (COM6)"}]';
const nothingReachable = async () => false;
const everythingReachable = async () => true;

async function run(
  config: HardwareConfig | null,
  over: { reach?: (h: string, p: number) => Promise<boolean>; runner?: PowerShellRunner; agentConfig?: string } = {},
) {
  const folder = mkdtempSync(join(dir, 'case-'));
  if (config) createHardwareStore(folder).save(config);
  return {
    folder,
    results: await checkHardware({
      dir: folder,
      run: over.runner ?? windows,
      reach: over.reach ?? everythingReachable,
      agentConfig: over.agentConfig,
    }),
  };
}
const levels = (rs: CheckResult[]) => rs.map((r) => r.level);
const fails = (rs: CheckResult[]) => rs.filter((r) => r.level === 'FAIL');
const NONE: HardwareConfig = { printer: null, drawer: null, scanner: null };

describe('the hardware check', () => {
  it('with nothing set, passes: a till without hardware works as before', async () => {
    const { results } = await run(null);
    expect(levels(results).every((l) => l === 'PASS')).toBe(true);
    expect(results[0]!.what).toBe('no hardware is set on this PC');
  });

  it('passes when every device that is set is found', async () => {
    const { results } = await run({
      printer: { transport: 'windows', name: 'POS-80' },
      drawer: { transport: 'com', port: 'COM6', baudRate: 9600, pin: 2, pulseMs: 50 },
      scanner: { transport: 'lan', host: '192.168.1.70', port: 4001 },
    });
    expect(fails(results)).toEqual([]);
    expect(results.find((r) => r.what.includes('POS-80'))?.level).toBe('PASS');
    expect(results.find((r) => r.what.startsWith("the drawer's COM port"))?.detail).toContain('Bluetooth');
  });

  it('fails a Windows printer that is not installed, and lists what is', async () => {
    const { results } = await run({ ...NONE, printer: { transport: 'windows', name: 'Epson TM-T20' } });
    const bad = fails(results);
    expect(bad).toHaveLength(1);
    expect(bad[0]!.what).toContain('Epson TM-T20');
    expect(bad[0]!.detail).toContain('POS-80');
  });

  it('fails a COM port this PC does not have, and says which ones it has', async () => {
    const { results } = await run({ ...NONE, printer: { transport: 'com', port: 'COM9', baudRate: 9600 } });
    expect(fails(results)[0]!.detail).toContain('no COM9');
    expect(fails(results)[0]!.detail).toContain('COM3, COM6');
  });

  it('fails a network device nothing answers at, for the printer, the drawer and the scanner alike', async () => {
    const { results } = await run(
      {
        printer: { transport: 'lan', host: '192.168.1.50', port: 9100 },
        drawer: { transport: 'lan', host: '192.168.1.60', port: 4000, pin: 2, pulseMs: 50 },
        scanner: { transport: 'lan', host: '192.168.1.70', port: 4001 },
      },
      { reach: nothingReachable },
    );
    expect(fails(results)).toHaveLength(3);
    expect(fails(results).every((r) => r.detail.includes('self-test slip'))).toBe(true);
  });

  it('fails two devices on the same COM port: a port has one user', async () => {
    const { results } = await run({
      printer: { transport: 'com', port: 'COM3', baudRate: 9600 },
      drawer: { transport: 'com', port: 'COM3', baudRate: 9600, pin: 2, pulseMs: 50 },
      scanner: { transport: 'com', port: 'COM3', baudRate: 9600 },
    });
    const text = fails(results)
      .map((r) => `${r.what} ${r.detail}`)
      .join('\n');
    expect(text).toContain('the drawer and the printer');
    expect(text).toContain('also used by the printer and the drawer');
  });

  it('warns, never fails, when Windows cannot be asked', async () => {
    const broken: PowerShellRunner = async () => {
      throw new Error('PowerShell is not available');
    };
    const { results } = await run(
      { ...NONE, printer: { transport: 'windows', name: 'POS-80' }, scanner: { transport: 'com', port: 'COM3', baudRate: 9600 } },
      { runner: broken },
    );
    expect(fails(results)).toEqual([]);
    expect(results.filter((r) => r.level === 'WARN').length).toBeGreaterThanOrEqual(2);
  });

  it('warns that a drawer setting does nothing for the branch server printer, which keeps its own pulse', async () => {
    const { results } = await run({ ...NONE, drawer: { transport: 'printer', pin: 5, pulseMs: 100 } });
    const warn = results.find((r) => r.level === 'WARN');
    expect(warn?.what).toBe('the drawer setting is used');
    expect(warn?.detail).toContain('print agent');
  });

  it('warns about a damaged hardware file and carries on as if nothing were set', async () => {
    const folder = mkdtempSync(join(dir, 'case-'));
    writeFileSync(join(folder, 'hardware.json'), '{ not json');
    const results = await checkHardware({ dir: folder, run: windows, reach: nothingReachable });
    expect(results[0]).toMatchObject({ level: 'WARN', what: 'the hardware file is readable' });
    expect(fails(results)).toEqual([]);
  });

  it('says whether this PC is enrolled as a print agent', async () => {
    const folder = mkdtempSync(join(dir, 'case-'));
    mkdirSync(join(folder, 'agent'));
    const file = join(folder, 'agent', 'agent.json');
    expect((await run(null, { agentConfig: file })).results.at(-1)).toMatchObject({ level: 'WARN' });
    writeFileSync(file, '{}');
    expect((await run(null, { agentConfig: file })).results.at(-1)).toMatchObject({ level: 'PASS' });
  });

  it('does not put a path to a secret or any token in what it says', async () => {
    const { results } = await run(
      { printer: { transport: 'lan', host: '192.168.1.50', port: 9100 }, drawer: null, scanner: null },
      { reach: nothingReachable },
    );
    expect(JSON.stringify(results)).not.toMatch(/token|password|secret/i);
  });
});

describe('reaching a network device', () => {
  it('opens a connection and closes it again without sending anything', async () => {
    const got: Buffer[] = [];
    const server = net.createServer((s) => s.on('data', (c) => got.push(c)));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    expect(await canReach('127.0.0.1', port)).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(got).toEqual([]); // nothing was sent: it cannot print or pulse anything
    await new Promise<void>((r) => server.close(() => r()));
    expect(await canReach('127.0.0.1', port, 500)).toBe(false);
  });
});
