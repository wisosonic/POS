import { describe, expect, it } from 'vitest';
import { drawerFromForm, emptyDrawerForm, formFromDrawer, type DrawerForm } from '../src/lib/hardware';

// docs/19 (H3): the cash drawer's form, without a browser. What a person fills in becomes exactly the setting the till's server accepts,
// or a sentence saying what is missing.
const form = (over: Partial<DrawerForm>): DrawerForm => ({ ...emptyDrawerForm(), ...over });
const problem = (f: DrawerForm) => {
  const r = drawerFromForm(f);
  return r.ok ? null : r.problem;
};

describe('the drawer form', () => {
  it('starts as "through the printer, pin 2, 50 ms": exactly what the branch server receipt does today', () => {
    expect(formFromDrawer(null)).toEqual(emptyDrawerForm());
    expect(drawerFromForm(emptyDrawerForm())).toEqual({ ok: true, drawer: { transport: 'printer', pin: 2, pulseMs: 50 } });
  });

  it('turns each way into the setting the server expects', () => {
    expect(drawerFromForm(form({ pin: '5', pulse: '120' }))).toEqual({ ok: true, drawer: { transport: 'printer', pin: 5, pulseMs: 120 } });
    expect(drawerFromForm(form({ kind: 'com', comPort: 'COM9', baud: '19200' }))).toEqual({
      ok: true,
      drawer: { transport: 'com', port: 'COM9', baudRate: 19200, pin: 2, pulseMs: 50 },
    });
    expect(drawerFromForm(form({ kind: 'lan', lanHost: ' 192.168.1.60 ', lanPort: '4000', pin: '5' }))).toEqual({
      ok: true,
      drawer: { transport: 'lan', host: '192.168.1.60', port: 4000, pin: 5, pulseMs: 50 },
    });
  });

  it('says what is missing instead of sending something the server would refuse', () => {
    for (const pulse of ['', '9', '501', '1.5', 'abc', '-50', '5000']) expect(problem(form({ pulse })), pulse).toContain('from 10 to 500');
    expect(problem(form({ kind: 'com' }))).toBe('Choose the COM port');
    expect(problem(form({ kind: 'com', comPort: 'COM3', baud: '1' }))).toBe('Choose the speed');
    expect(problem(form({ kind: 'lan', lanHost: '8.8.8.8' }))).toContain('shop network');
    expect(problem(form({ kind: 'lan', lanHost: '10.0.0.5', lanPort: '0' }))).toContain('1 to 65535');
    expect(problem(form({ pulse: '10' }))).toBeNull();
    expect(problem(form({ pulse: '500' }))).toBeNull();
  });

  it('shows a saved setting back in the form, and the same form saves the same setting', () => {
    for (const drawer of [
      { transport: 'printer', pin: 5, pulseMs: 80 },
      { transport: 'com', port: 'COM7', baudRate: 38400, pin: 2, pulseMs: 200 },
      { transport: 'lan', host: '172.16.4.9', port: 9101, pin: 5, pulseMs: 50 },
    ] as const) {
      expect(drawerFromForm(formFromDrawer(drawer))).toEqual({ ok: true, drawer });
    }
  });
});
