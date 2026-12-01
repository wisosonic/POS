import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, get, post } from '../lib/api';
import { lbp } from '../lib/format';
import { useT } from '../lib/lang';
import { canCatalog, type Me } from '../lib/session';

type Rate = { id: number; rateLbpPerUsd: number; effectiveFrom: string; createdAt: string };

/** A new rate this far from the one in force is more likely a typo (an extra zero) than a real move. */
const SUSPICIOUS = 0.1;

const when = (iso: string) => `${iso.slice(0, 10)} ${new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

/** Whole lira only: digits, with spaces or commas as separators. Anything else is not a rate. */
export function parseRate(text: string): number | null {
  const clean = text.replace(/[\s,]/g, '');
  if (!/^\d{1,9}$/.test(clean)) return null;
  const n = Number(clean);
  return n >= 1 && n <= 100_000_000 ? n : null;
}

/**
 * The chain's exchange rate (docs/12 §15, docs/18). Every connected branch receives it; a connected branch cannot set its own. A rate is added, never
 * edited: the newest one that has started is the one in force, and sales already made keep the rate they were made at.
 */
export function RatesPage({ me }: { me: Me }) {
  const t = useT();
  const canEdit = canCatalog(me);
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['rates'], queryFn: () => get<{ data: Rate[] }>('/exchange-rates').then((r) => r.data) });
  const [value, setValue] = useState('');
  const [later, setLater] = useState(false);
  const [start, setStart] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const now = Date.now();
  const rows = list.data ?? [];
  const current = rows.find((r) => Date.parse(r.effectiveFrom) <= now);

  const add = useMutation({
    mutationFn: (body: { rateLbpPerUsd: number; effectiveFrom?: string }) => post<Rate>('/exchange-rates', body),
    onSuccess: async (r) => {
      setError('');
      setMessage(
        Date.parse(r.effectiveFrom) > Date.now()
          ? t('The new rate is saved and starts at the time you chose.')
          : t('1$ = {rate} from now on. Every connected branch receives it within moments.', { rate: lbp(r.rateLbpPerUsd) }),
      );
      setValue('');
      setLater(false);
      setStart('');
      await queryClient.invalidateQueries({ queryKey: ['rates'] });
    },
    onError: (e) => {
      setMessage('');
      setError(e instanceof ApiError ? e.message : t('The rate could not be saved.'));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setMessage('');
    const rate = parseRate(value);
    if (rate === null) return setError(t('Type how many lira one dollar is worth, in whole numbers, for example 90,000.'));
    if (later && !start) return setError(t('Choose when the new rate starts.'));
    if (current && Math.abs(rate - current.rateLbpPerUsd) / current.rateLbpPerUsd > SUSPICIOUS) {
      const ok = window.confirm(
        t('This changes the rate from {old} to {new}, more than {percent}%. Is that right?', {
          old: lbp(current.rateLbpPerUsd),
          new: lbp(rate),
          percent: String(SUSPICIOUS * 100),
        }),
      );
      if (!ok) return;
    }
    setError('');
    add.mutate({ rateLbpPerUsd: rate, ...(later ? { effectiveFrom: new Date(start).toISOString() } : {}) });
  }

  return (
    <div className="stack">
      <h1>{t('Exchange rate')}</h1>
      <section className="tile">
        <span className="muted">{t('Right now')}</span>
        <strong data-testid="current-rate">
          {current ? t('1$ = {rate}', { rate: lbp(current.rateLbpPerUsd) }) : list.isLoading ? '…' : t('No rate is set yet.')}
        </strong>
        {current && <span className="muted small">{t('Since {when}', { when: when(current.effectiveFrom) })}</span>}
        {!current && !list.isLoading && (
          <span className="muted">{canEdit ? t('Set today’s rate below.') : t('Someone with the catalog role sets it.')}</span>
        )}
      </section>

      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {message && <div className="banner ok">{message}</div>}

      {canEdit && (
        <form className="card stack" onSubmit={submit}>
          <label className="field">
            {t('New rate (L.L. for one dollar)')}
            <input className="num" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" />
          </label>
          <p className="muted small">
            {t('Every connected branch uses it for sales from now on. Sales already made keep the rate they were made at.')}
          </p>
          <label className="check">
            <input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> {t('Start it later')}
          </label>
          {later && (
            <label className="field">
              {t('Starts at')}
              <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
          )}
          <div>
            <button type="submit" className="btn primary" disabled={add.isPending}>
              {add.isPending ? t('Saving…') : t('Set the rate')}
            </button>
          </div>
        </form>
      )}

      <section className="card">
        <h2>{t('Earlier rates')}</h2>
        {list.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('From')}</th>
                  <th className="num">{t('1$ =')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 30).map((r) => (
                  <tr key={r.id} data-testid="rate-row">
                    <td className="muted">{when(r.effectiveFrom)}</td>
                    <td className="num">{lbp(r.rateLbpPerUsd)}</td>
                    <td className="muted">
                      {Date.parse(r.effectiveFrom) > now ? t('Not in force yet') : r.id === current?.id ? t('In force') : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
