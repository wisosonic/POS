import { describe, expect, it } from 'vitest';
import { emptyScannerForm, formFromScanner, scannerFromForm, type ScannerForm } from '../src/lib/hardware';
import { watchScans, type ScanFeedApi } from '../src/lib/scanFeed';

// docs/19 (H4): a scanner that is not a keyboard. The form that sets it up, and how the screens read its codes from the till's own server.
const form = (over: Partial<ScannerForm>): ScannerForm => ({ ...emptyScannerForm(), ...over });

describe('the scanner form', () => {
  it('starts as a keyboard scanner, which needs no setting at all', () => {
    expect(emptyScannerForm().kind).toBe('keyboard');
    expect(scannerFromForm(emptyScannerForm())).toEqual({ ok: true, scanner: null });
    expect(formFromScanner(null)).toEqual(emptyScannerForm());
  });

  it('turns a COM port or a network scanner into the setting the till expects', () => {
    expect(scannerFromForm(form({ kind: 'com', comPort: 'COM5', baud: '19200' }))).toEqual({
      ok: true,
      scanner: { transport: 'com', port: 'COM5', baudRate: 19200 },
    });
    expect(scannerFromForm(form({ kind: 'lan', lanHost: ' 192.168.1.70 ', lanPort: '4001' }))).toEqual({
      ok: true,
      scanner: { transport: 'lan', host: '192.168.1.70', port: 4001 },
    });
  });

  it('says what is missing instead of sending something the till would refuse', () => {
    const problem = (f: ScannerForm) => {
      const r = scannerFromForm(f);
      return r.ok ? null : r.problem;
    };
    expect(problem(form({ kind: 'com' }))).toBe('Choose the COM port');
    expect(problem(form({ kind: 'com', comPort: 'COM3', baud: '7' }))).toBe('Choose the speed');
    expect(problem(form({ kind: 'lan', lanHost: '8.8.8.8', lanPort: '4001' }))).toContain('shop network');
    for (const port of ['', '0', '65536', 'abc', '1.5'])
      expect(problem(form({ kind: 'lan', lanHost: '10.0.0.5', lanPort: port }))).toContain('1 to 65535');
  });

  it('shows a saved setting back in the form, and the same form saves the same setting', () => {
    for (const scanner of [
      { transport: 'com', port: 'COM7', baudRate: 38400 },
      { transport: 'lan', host: '172.16.4.9', port: 9004 },
    ] as const)
      expect(scannerFromForm(formFromScanner(scanner))).toEqual({ ok: true, scanner });
  });
});

describe('reading the scans on the screen', () => {
  type Answer = { seq: number; scans: { seq: number; code: string }[] };
  /** A made-up till program: the info it gives, and the answers to each poll in turn (an Error is a poll that failed). */
  function api(info: { configured: boolean; seq: number } | null, answers: (Answer | Error)[], stop: AbortController) {
    const asked: number[] = [];
    const slept: number[] = [];
    const fake: ScanFeedApi = {
      info: async () => info,
      poll: async (after) => {
        asked.push(after);
        const next = answers.shift();
        if (!next) {
          stop.abort(); // nothing more to say: the screen is closed
          return { seq: after, scans: [] };
        }
        if (next instanceof Error) throw next;
        return next;
      },
      sleep: async (ms) => void slept.push(ms),
    };
    return { fake, asked, slept };
  }

  it('does nothing for a keyboard scanner, or when there is no till program to ask', async () => {
    for (const info of [null, { configured: false, seq: 0 }]) {
      const stop = new AbortController();
      const { fake, asked } = api(info, [], stop);
      const codes: string[] = [];
      await watchScans(
        (c) => codes.push(c),
        stop.signal,
        () => false,
        fake,
      );
      expect(asked).toEqual([]);
      expect(codes).toEqual([]);
    }
  });

  it('starts after the newest scan, hands over each code in order, and asks again from the last number', async () => {
    const stop = new AbortController();
    const { fake, asked } = api(
      { configured: true, seq: 7 },
      [
        {
          seq: 9,
          scans: [
            { seq: 8, code: '111' },
            { seq: 9, code: '222' },
          ],
        },
        { seq: 9, scans: [] },
        { seq: 10, scans: [{ seq: 10, code: '333' }] },
      ],
      stop,
    );
    const codes: string[] = [];
    await watchScans(
      (c) => codes.push(c),
      stop.signal,
      () => false,
      fake,
    );
    expect(codes).toEqual(['111', '222', '333']);
    expect(asked).toEqual([7, 9, 9, 10]);
  });

  it('drops a scan that arrives while a dialog is open, as a keyboard scan is dropped, and takes the next one', async () => {
    const stop = new AbortController();
    let dialog = true;
    const { fake } = api(
      { configured: true, seq: 0 },
      [
        { seq: 1, scans: [{ seq: 1, code: 'DROPPED' }] },
        { seq: 2, scans: [{ seq: 2, code: 'KEPT' }] },
      ],
      stop,
    );
    const codes: string[] = [];
    await watchScans(
      (c) => {
        codes.push(c);
      },
      stop.signal,
      () => {
        const was = dialog;
        dialog = false; // the dialog is closed after the first scan
        return was;
      },
      fake,
    );
    expect(codes).toEqual(['KEPT']);
  });

  it('tries again, slowly, when the till program does not answer, and carries on without losing its place', async () => {
    const stop = new AbortController();
    const { fake, asked, slept } = api(
      { configured: true, seq: 3 },
      [new Error('down'), new Error('down'), new Error('down'), { seq: 4, scans: [{ seq: 4, code: 'BACK' }] }],
      stop,
    );
    const codes: string[] = [];
    await watchScans(
      (c) => codes.push(c),
      stop.signal,
      () => false,
      fake,
    );
    expect(codes).toEqual(['BACK']);
    expect(slept).toEqual([500, 1000, 2000]); // a little longer each time
    expect(asked.slice(0, 4)).toEqual([3, 3, 3, 3]);
  });

  it('follows the till program when it started again and its numbers began over', async () => {
    const stop = new AbortController();
    const { fake, asked } = api(
      { configured: true, seq: 50 },
      [
        { seq: 2, scans: [] },
        { seq: 3, scans: [{ seq: 3, code: 'AFTER-RESTART' }] },
      ],
      stop,
    );
    const codes: string[] = [];
    await watchScans(
      (c) => codes.push(c),
      stop.signal,
      () => false,
      fake,
    );
    expect(asked.slice(0, 3)).toEqual([50, 2, 3]);
    expect(codes).toEqual(['AFTER-RESTART']);
  });
});
