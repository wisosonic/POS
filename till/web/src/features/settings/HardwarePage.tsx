import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import { DrawerCard } from './DrawerCard';
import { ScannerCard } from './ScannerCard';
import {
  BAUD_RATES,
  formFromPrinter,
  getHardware,
  HardwareError,
  listPorts,
  listPrinters,
  printerFromForm,
  saveHardware,
  testPrint,
  type ComPort,
  type Kind,
  type PrinterForm,
} from '../../lib/hardware';
import { useT } from '../../store/lang';
import { toast } from '../../store/toast';

/**
 * How this till PC's receipt printer is connected (docs/19-till-hardware.md): the branch server's own printer (as before), a printer
 * installed in Windows, a COM port (USB-serial, or a Bluetooth printer paired in Windows) or a printer on the shop network. The setting
 * is kept by the till's own server on this PC, so it only works on the till PC itself, and only for an admin.
 */
export function HardwarePage() {
  const t = useT();
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ['till-hardware'], queryFn: getHardware, staleTime: 0, retry: false });
  const [form, setForm] = useState<PrinterForm | null>(null);
  const [printers, setPrinters] = useState<string[]>([]);
  const [ports, setPorts] = useState<ComPort[]>([]);
  const [listNote, setListNote] = useState('');
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Fill the form once, when the saved setting arrives.
  const saved = state.data && state.data !== 'elsewhere' ? state.data : null;
  useEffect(() => {
    if (saved) setForm(formFromPrinter(saved.printer));
  }, [saved]);

  async function refreshLists() {
    setListNote('');
    try {
      const [p, c] = await Promise.all([listPrinters(), listPorts()]);
      setPrinters(p.printers);
      setPorts(c.ports);
      if (p.detail || c.detail) setListNote(t('The lists could not be read from Windows.'));
    } catch (e) {
      setError(explain(e));
    }
  }
  // Read what this PC has, once the saved setting is shown.
  useEffect(() => {
    if (saved) void refreshLists();
  }, [saved === null]);

  const problems: Record<string, string> = {
    LOCAL_ONLY: t('Open this page on the till PC itself: the hardware is set on the PC it is plugged into.'),
    FORBIDDEN: t('Only an admin can change the hardware.'),
    UNAUTHENTICATED: t('Sign in again, then try once more.'),
    BRANCH_UNREACHABLE: t('The branch server did not answer, so the sign-in could not be checked.'),
    BRANCH_NOT_CONFIGURED: t('The branch server address is not set yet.'),
    NO_PRINTER: t('Set the printer on this PC first: the drawer is opened through it.'),
    TILL_DOWN: t('The till program on this PC does not answer.'),
  };
  function explain(e: unknown): string {
    if (e instanceof HardwareError) return problems[e.code] ?? e.message;
    return e instanceof Error ? e.message : t('Something went wrong');
  }

  const set = (patch: Partial<PrinterForm>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setResult(null);
    setError('');
  };

  const parsed = form ? printerFromForm(form) : null;
  const problem = parsed && !parsed.ok ? t(parsed.problem) : '';

  async function test() {
    if (!parsed?.ok) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const r = await testPrint(parsed.printer ?? undefined);
      setResult({
        ok: r.ok,
        text: r.ok ? t('A test slip was sent. Check that it came out of the printer.') : (r.detail ?? t('The printer did not answer.')),
      });
    } catch (e) {
      setError(explain(e));
    }
    setBusy(false);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!parsed?.ok) return;
    setBusy(true);
    setError('');
    try {
      await saveHardware(parsed.printer);
      toast.success(t('Saved. Receipts from this till now use this printer.'));
      await queryClient.invalidateQueries({ queryKey: ['till-hardware'] });
    } catch (err) {
      setError(explain(err));
    }
    setBusy(false);
  }

  const kinds: { kind: Kind; label: string }[] = [
    { kind: 'branch', label: t('The branch server prints (as before)') },
    { kind: 'windows', label: t('USB: a printer installed in Windows') },
    { kind: 'com', label: t('COM port (USB-serial or Bluetooth)') },
    { kind: 'lan', label: t('Network (LAN)') },
  ];
  // The saved choice stays selectable even when Windows no longer lists it, so it is never silently changed.
  const printerNames = form?.windowsName && !printers.includes(form.windowsName) ? [form.windowsName, ...printers] : printers;
  const portList: ComPort[] =
    form?.comPort && !ports.some((p) => p.port === form.comPort) ? [{ port: form.comPort, label: form.comPort }, ...ports] : ports;

  return (
    <main className="page">
      <h1>
        <Icon name="hardware" size={26} />
        {t('Hardware')}
      </h1>
      {state.isLoading ? (
        <p className="muted">{t('Loading…')}</p>
      ) : state.isError ? (
        <div className="error-text" role="alert">
          {explain(state.error)}
        </div>
      ) : state.data === null ? (
        <section className="card" style={{ padding: 16 }}>
          <p style={{ margin: 0 }}>{t('This till is served by the branch server itself, so there is no hardware to set here.')}</p>
        </section>
      ) : state.data === 'elsewhere' ? (
        <section className="card" style={{ padding: 16 }}>
          <p style={{ margin: 0 }}>{problems.LOCAL_ONLY}</p>
        </section>
      ) : form ? (
        <div style={{ display: 'grid', gap: 16 }}>
          <form
            onSubmit={save}
            aria-label={t('Receipt printer')}
            className="card"
            style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560 }}
          >
            <h2 style={{ margin: 0 }}>{t('Receipt printer')}</h2>
            <p className="hint" style={{ margin: 0 }}>
              {t('Now: {what}', { what: saved?.description ?? '' })}
            </p>
            <label className="field">
              {t('How the printer is connected')}
              <select value={form.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
                {kinds.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>

            {form.kind === 'branch' && (
              <p className="hint" style={{ margin: 0 }}>
                {t('Nothing is set on this PC. The receipt is printed by the branch server, as before.')}
              </p>
            )}

            {form.kind === 'windows' && (
              <label className="field">
                {t('Printer')}
                <select value={form.windowsName} onChange={(e) => set({ windowsName: e.target.value })}>
                  <option value="">{t('Choose a printer…')}</option>
                  {printerNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                <span className="hint">{t('Install the printer in Windows first. It then appears in this list.')}</span>
              </label>
            )}

            {form.kind === 'com' && (
              <>
                <label className="field">
                  {t('COM port')}
                  <select value={form.comPort} onChange={(e) => set({ comPort: e.target.value })}>
                    <option value="">{t('Choose a port…')}</option>
                    {portList.map((p) => (
                      <option key={p.port} value={p.port}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <span className="hint">
                    {t('For a Bluetooth printer, pair it in Windows first: Windows then gives it a COM port, which appears here.')}
                  </span>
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
                  <span className="hint">{t('It must match the printer. Most receipt printers use 9600 or 115200.')}</span>
                </label>
              </>
            )}

            {form.kind === 'lan' && (
              <>
                <label className="field">
                  {t('Printer address')}
                  <input
                    value={form.lanHost}
                    onChange={(e) => set({ lanHost: e.target.value })}
                    placeholder="192.168.1.50"
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="decimal"
                    dir="ltr"
                  />
                  <span className="hint">
                    {t('The address printed on the printer self-test slip. Only shop network addresses are accepted.')}
                  </span>
                </label>
                <label className="field">
                  {t('Port')}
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

            {(form.kind === 'windows' || form.kind === 'com') && (
              <div className="toolbar" style={{ margin: 0 }}>
                <button type="button" className="btn" disabled={busy} onClick={() => void refreshLists()}>
                  {t('Refresh the lists')}
                </button>
                {listNote && <span className="muted">{listNote}</span>}
              </div>
            )}

            {problem && form.kind !== 'branch' && (
              <p className="hint" style={{ margin: 0 }}>
                {problem}
              </p>
            )}
            {result && (
              <div role="status" data-testid="printer-result" className={result.ok ? 'ok-text' : 'error-text'}>
                {result.text}
              </div>
            )}
            {error && (
              <div className="error-text" role="alert">
                {error}
              </div>
            )}
            <p className="hint" style={{ margin: 0 }}>
              {t('This applies to a till that prints through its print agent on this PC.')}
            </p>
            <div className="toolbar" style={{ margin: 0 }}>
              <button type="button" className="btn" disabled={busy || !parsed?.ok || form.kind === 'branch'} onClick={() => void test()}>
                {t('Test print')}
              </button>
              <button className="btn primary" type="submit" disabled={busy || !parsed?.ok}>
                {t('Save')}
              </button>
            </div>
          </form>
          <DrawerCard
            saved={saved?.drawer ?? null}
            description={saved?.drawerDescription ?? ''}
            ports={ports}
            explain={explain}
            onSaved={() => queryClient.invalidateQueries({ queryKey: ['till-hardware'] })}
          />
          <ScannerCard
            saved={saved?.scanner ?? null}
            description={saved?.scannerDescription ?? ''}
            ports={ports}
            explain={explain}
            onSaved={() => queryClient.invalidateQueries({ queryKey: ['till-hardware'] })}
          />
        </div>
      ) : null}
    </main>
  );
}
