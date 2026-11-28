import { describe, expect, it } from 'vitest';
import { emptyForm, formFromPrinter, isShopAddress, printerFromForm, type PrinterForm } from '../src/lib/hardware';

// docs/19 (H2): the Hardware page's form, without a browser. What a person fills in becomes exactly the setting the till's server
// accepts, or a sentence saying what is missing. Nothing that the server would refuse is ever sent.
const form = (over: Partial<PrinterForm>): PrinterForm => ({ ...emptyForm(), ...over });

describe('the printer form', () => {
  it('starts as "the branch server prints", which saves as no setting at all', () => {
    expect(emptyForm().kind).toBe('branch');
    expect(printerFromForm(emptyForm())).toEqual({ ok: true, printer: null });
    expect(formFromPrinter(null)).toEqual(emptyForm());
  });

  it('turns each kind into the setting the server expects', () => {
    expect(printerFromForm(form({ kind: 'windows', windowsName: '  POS-80 ' }))).toEqual({
      ok: true,
      printer: { transport: 'windows', name: 'POS-80' },
    });
    expect(printerFromForm(form({ kind: 'com', comPort: 'COM6', baud: '115200' }))).toEqual({
      ok: true,
      printer: { transport: 'com', port: 'COM6', baudRate: 115200 },
    });
    expect(printerFromForm(form({ kind: 'lan', lanHost: ' 192.168.1.50 ', lanPort: '9100' }))).toEqual({
      ok: true,
      printer: { transport: 'lan', host: '192.168.1.50', port: 9100 },
    });
  });

  it('says what is missing instead of sending something the server would refuse', () => {
    const problem = (f: PrinterForm) => {
      const r = printerFromForm(f);
      return r.ok ? null : r.problem;
    };
    expect(problem(form({ kind: 'windows' }))).toBe('Choose the printer from the list');
    expect(problem(form({ kind: 'com' }))).toBe('Choose the COM port');
    expect(problem(form({ kind: 'com', comPort: 'COM1; calc' }))).toBe('Choose the COM port');
    expect(problem(form({ kind: 'com', comPort: 'COM3', baud: '12345' }))).toBe('Choose the speed');
    expect(problem(form({ kind: 'lan', lanHost: '8.8.8.8' }))).toContain('shop network');
    expect(problem(form({ kind: 'lan', lanHost: 'printer.local' }))).toContain('shop network');
    for (const port of ['', '0', '70000', 'abc', '91.5', '-1'])
      expect(problem(form({ kind: 'lan', lanHost: '10.0.0.5', lanPort: port }))).toContain('1 to 65535');
  });

  it('shows a saved setting back in the form, and the same form saves the same setting', () => {
    for (const printer of [
      { transport: 'windows', name: 'Epson TM-T20' },
      { transport: 'com', port: 'COM7', baudRate: 19200 },
      { transport: 'lan', host: '172.16.4.9', port: 9101 },
    ] as const) {
      expect(printerFromForm(formFromPrinter(printer))).toEqual({ ok: true, printer });
    }
  });

  it('accepts shop network addresses only, like the till server', () => {
    for (const ok of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.100.200']) expect(isShopAddress(ok)).toBe(true);
    for (const no of ['172.15.0.1', '172.32.0.1', '192.169.1.1', '8.8.8.8', '127.0.0.1', '1.2.3', '192.168.1.256', 'localhost', ''])
      expect(isShopAddress(no)).toBe(false);
  });
});
