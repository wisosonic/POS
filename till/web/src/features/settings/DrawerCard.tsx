import { useEffect, useState, type FormEvent } from 'react';
import {
  BAUD_RATES,
  drawerFromForm,
  emptyDrawerForm,
  formFromDrawer,
  MAX_PULSE_MS,
  MIN_PULSE_MS,
  saveDrawer,
  testDrawer,
  type ComPort,
  type DrawerConfig,
  type DrawerForm,
  type DrawerKind,
} from '../../lib/hardware';
import { useT } from '../../store/lang';
import { toast } from '../../store/toast';

/**
 * How the cash drawer is opened on this till PC (docs/19-till-hardware.md §3). The server decides WHEN it opens (the first print of a sale
 * that took cash, never a reprint); this only says HOW: through the printer (the usual way, with the connector and the length of the
 * pulse), or on its own COM port or network address. Part of the Hardware page.
 */
export function DrawerCard({
  saved,
  description,
  ports,
  explain,
  onSaved,
}: {
  saved: DrawerConfig | null;
  description: string;
  ports: ComPort[];
  explain: (e: unknown) => string;
  onSaved: () => void | Promise<void>;
}) {
  const t = useT();
  const [form, setForm] = useState<DrawerForm>(emptyDrawerForm());
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => setForm(formFromDrawer(saved)), [saved]);

  const set = (patch: Partial<DrawerForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setResult(null);
    setError('');
  };
  const parsed = drawerFromForm(form);
  const problem = parsed.ok ? '' : t(parsed.problem);
  const portList: ComPort[] =
    form.comPort && !ports.some((p) => p.port === form.comPort) ? [{ port: form.comPort, label: form.comPort }, ...ports] : ports;

  async function test() {
    if (!parsed.ok) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const r = await testDrawer(parsed.drawer);
      setResult({
        ok: r.ok,
        text: r.ok ? t('The drawer was told to open. Check that it did.') : (r.detail ?? t('The drawer did not answer.')),
      });
    } catch (e) {
      setError(explain(e));
    }
    setBusy(false);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!parsed.ok) return;
    setBusy(true);
    setError('');
    try {
      await saveDrawer(parsed.drawer);
      toast.success(t('Saved. The cash drawer now opens this way.'));
      await onSaved();
    } catch (err) {
      setError(explain(err));
    }
    setBusy(false);
  }

  const kinds: { kind: DrawerKind; label: string }[] = [
    { kind: 'printer', label: t('Through the printer (the drawer cable goes into the printer)') },
    { kind: 'com', label: t('Its own COM port') },
    { kind: 'lan', label: t('Network (LAN)') },
  ];

  return (
    <form onSubmit={save} aria-label={t('Cash drawer')} className="card" style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560 }}>
      <h2 style={{ margin: 0 }}>{t('Cash drawer')}</h2>
      <p className="hint" style={{ margin: 0 }}>
        {t('Now: {what}', { what: description })}
      </p>
      <label className="field">
        {t('How the drawer is opened')}
        <select value={form.kind} onChange={(e) => set({ kind: e.target.value as DrawerKind })}>
          {kinds.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
        <span className="hint">{t('The till still decides when the drawer opens: on a sale that took cash, never on a reprint.')}</span>
      </label>

      {form.kind === 'com' && (
        <>
          <label className="field">
            {t('Drawer COM port')}
            <select value={form.comPort} onChange={(e) => set({ comPort: e.target.value })}>
              <option value="">{t('Choose a port…')}</option>
              {portList.map((p) => (
                <option key={p.port} value={p.port}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('Speed (baud)')}
            <select value={form.baud} onChange={(e) => set({ baud: e.target.value })}>
              {BAUD_RATES.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
        </>
      )}

      {form.kind === 'lan' && (
        <>
          <label className="field">
            {t('Drawer address')}
            <input
              value={form.lanHost}
              onChange={(e) => set({ lanHost: e.target.value })}
              placeholder="192.168.1.60"
              autoComplete="off"
              spellCheck={false}
              inputMode="decimal"
              dir="ltr"
            />
          </label>
          <label className="field">
            {t('Drawer port')}
            <input
              value={form.lanPort}
              onChange={(e) => set({ lanPort: e.target.value })}
              inputMode="numeric"
              autoComplete="off"
              dir="ltr"
            />
          </label>
        </>
      )}

      <label className="field">
        {t('Drawer connector on the printer')}
        <select value={form.pin} onChange={(e) => set({ pin: e.target.value as '2' | '5' })}>
          <option value="2">{t('Pin 2 (most drawers)')}</option>
          <option value="5">{t('Pin 5')}</option>
        </select>
        <span className="hint">{t('If the drawer does not open, try the other pin.')}</span>
      </label>
      <label className="field">
        {t('Pulse length (milliseconds)')}
        <input value={form.pulse} onChange={(e) => set({ pulse: e.target.value })} inputMode="numeric" autoComplete="off" dir="ltr" />
        <span className="hint">
          {t('From {min} to {max}. 50 suits most drawers; a stiff one may need longer.', {
            min: String(MIN_PULSE_MS),
            max: String(MAX_PULSE_MS),
          })}
        </span>
      </label>

      {problem && (
        <p className="hint" style={{ margin: 0 }}>
          {problem}
        </p>
      )}
      {result && (
        <div role="status" data-testid="drawer-result" className={result.ok ? 'ok-text' : 'error-text'}>
          {result.text}
        </div>
      )}
      {error && (
        <div className="error-text" role="alert">
          {error}
        </div>
      )}
      <div className="toolbar" style={{ margin: 0 }}>
        <button type="button" className="btn" disabled={busy || !parsed.ok} onClick={() => void test()}>
          {t('Test drawer')}
        </button>
        <button className="btn primary" type="submit" disabled={busy || !parsed.ok}>
          {t('Save')}
        </button>
      </div>
    </form>
  );
}
