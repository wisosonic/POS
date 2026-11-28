import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useScanner } from '../../hooks/useScanner';
import {
  BAUD_RATES,
  emptyScannerForm,
  formFromScanner,
  getScannerInfo,
  saveScanner,
  scannerFromForm,
  testScan,
  type ComPort,
  type ScannerConfig,
  type ScannerForm,
  type ScannerKind,
} from '../../lib/hardware';
import { useT } from '../../store/lang';
import { toast } from '../../store/toast';

/**
 * How the barcode scanner reaches this till (docs/19-till-hardware.md §3). A USB or Bluetooth keyboard scanner needs nothing: it types the
 * code like a keyboard. One on a COM port (USB-serial, or Bluetooth paired in Windows) or on the network is read by the till's own server
 * and its codes reach the screens the same way. Part of the Hardware page.
 */
export function ScannerCard({
  saved,
  description,
  ports,
  explain,
  onSaved,
}: {
  saved: ScannerConfig | null;
  description: string;
  ports: ComPort[];
  explain: (e: unknown) => string;
  onSaved: () => void | Promise<void>;
}) {
  const t = useT();
  const [form, setForm] = useState<ScannerForm>(emptyScannerForm());
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A keyboard scanner is tested right here: the page listens for the burst of keys a scanner makes, for a short time.
  const [listening, setListening] = useState(false);
  // How the saved scanner is doing (connected, or why not): asked again every few seconds while this card is open.
  const info = useQuery({ queryKey: ['till-scanner'], queryFn: getScannerInfo, refetchInterval: 3000, staleTime: 0, retry: false });

  useEffect(() => setForm(formFromScanner(saved)), [saved]);
  useScanner((code) => {
    setListening(false);
    setResult({ ok: true, text: t('Read: {code}', { code }) });
  }, listening);
  useEffect(() => {
    if (!listening) return;
    const timer = window.setTimeout(() => {
      setListening(false);
      setResult({ ok: false, text: t('Nothing was scanned. Click Test scan, then scan a barcode.') });
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [listening, t]);

  const set = (patch: Partial<ScannerForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setResult(null);
    setListening(false);
    setError('');
  };
  const parsed = scannerFromForm(form);
  const problem = parsed.ok ? '' : t(parsed.problem);
  const portList: ComPort[] =
    form.comPort && !ports.some((p) => p.port === form.comPort) ? [{ port: form.comPort, label: form.comPort }, ...ports] : ports;

  async function test() {
    if (!parsed.ok) return;
    setError('');
    setResult(null);
    if (!parsed.scanner) {
      setListening(true); // a keyboard scanner: the page itself listens
      return;
    }
    setBusy(true);
    try {
      const r = await testScan(parsed.scanner);
      setResult({ ok: r.ok, text: r.ok ? t('Read: {code}', { code: r.code ?? '' }) : (r.detail ?? t('Nothing was scanned.')) });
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
      await saveScanner(parsed.scanner);
      toast.success(t('Saved. The till now reads the scanner this way.'));
      await onSaved();
    } catch (err) {
      setError(explain(err));
    }
    setBusy(false);
  }

  const kinds: { kind: ScannerKind; label: string }[] = [
    { kind: 'keyboard', label: t('Keyboard (USB or Bluetooth): nothing to set up') },
    { kind: 'com', label: t('COM port (USB-serial or Bluetooth)') },
    { kind: 'lan', label: t('Network (LAN)') },
  ];
  const live = info.data && info.data.configured ? info.data : null;
  const stateText = live
    ? live.state === 'connected'
      ? t('Reading the scanner: connected.')
      : live.state === 'error'
        ? t('The scanner is not available: {why}. The till keeps trying.', { why: live.detail ?? '' })
        : t('Connecting to the scanner…')
    : '';

  return (
    <form
      onSubmit={save}
      aria-label={t('Barcode scanner')}
      className="card"
      style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560 }}
    >
      <h2 style={{ margin: 0 }}>{t('Barcode scanner')}</h2>
      <p className="hint" style={{ margin: 0 }}>
        {t('Now: {what}', { what: description })}
      </p>
      {stateText && (
        <p
          role="status"
          data-testid="scanner-state"
          className={live?.state === 'connected' ? 'ok-text' : 'error-text'}
          style={{ margin: 0 }}
        >
          {stateText}
        </p>
      )}
      <label className="field">
        {t('How the scanner is connected')}
        <select value={form.kind} onChange={(e) => set({ kind: e.target.value as ScannerKind })}>
          {kinds.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
        <span className="hint">
          {t('Most scanners work as a keyboard and need nothing here. The scanner must end each code with Enter (a carriage return).')}
        </span>
      </label>

      {form.kind === 'com' && (
        <>
          <label className="field">
            {t('Scanner COM port')}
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
            {t('Scanner address')}
            <input
              value={form.lanHost}
              onChange={(e) => set({ lanHost: e.target.value })}
              placeholder="192.168.1.70"
              autoComplete="off"
              spellCheck={false}
              inputMode="decimal"
              dir="ltr"
            />
            <span className="hint">{t('The till connects to the scanner at this address. Only shop network addresses are accepted.')}</span>
          </label>
          <label className="field">
            {t('Scanner port')}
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

      {problem && (
        <p className="hint" style={{ margin: 0 }}>
          {problem}
        </p>
      )}
      {listening && (
        <p role="status" className="hint" style={{ margin: 0 }}>
          {t('Scan a barcode now…')}
        </p>
      )}
      {result && (
        <div role="status" data-testid="scan-result" className={result.ok ? 'ok-text' : 'error-text'}>
          {result.text}
        </div>
      )}
      {error && (
        <div className="error-text" role="alert">
          {error}
        </div>
      )}
      <div className="toolbar" style={{ margin: 0 }}>
        <button type="button" className="btn" disabled={busy || listening || !parsed.ok} onClick={() => void test()}>
          {t('Test scan')}
        </button>
        <button className="btn primary" type="submit" disabled={busy || !parsed.ok}>
          {t('Save')}
        </button>
      </div>
    </form>
  );
}
