import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, get, post } from '../lib/api';
import { lbp, parseMinor } from '../lib/format';
import { useT } from '../lib/lang';

type Stop = {
  id: number;
  customerName: string;
  phone: string;
  zone: string;
  address: string;
  note: string | null;
  toCollectLbp: number;
  report: { outcome: string; cashLbp: number; reason: string | null } | null;
};

/**
 * The driver's phone page (docs/22 §10): what is out with him, where to go, how much to collect, and one report per order: delivered (with the cash he
 * collected) or could not deliver (with why). The report moves no stock and no money: the shop's manager counts the cash and settles it. Only a driver's own
 * account gets this section; for anyone else HQ answers "not a driver" and nothing is shown.
 */
export function DriverDeliveries() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['driver-me'], queryFn: () => get<{ isDriver: boolean }>('/driver/me') });
  const list = useQuery({
    queryKey: ['driver-orders'],
    enabled: me.data?.isDriver === true,
    queryFn: () => get<{ driver: { name: string }; data: Stop[] }>('/driver/orders'),
    refetchInterval: 30_000,
  });
  const [open, setOpen] = useState<{ id: number; kind: 'delivered' | 'failed' } | null>(null);
  const [cash, setCash] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const send = useMutation({
    mutationFn: (v: { id: number; body: object }) => post(`/driver/orders/${v.id}/report`, v.body),
    onSuccess: async () => {
      setOpen(null);
      setError('');
      await queryClient.invalidateQueries({ queryKey: ['driver-orders'] });
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('That could not be done.')),
  });
  if (!me.data?.isDriver) return null;
  const stops = list.data?.data ?? [];
  const waiting = stops.filter((s) => !s.report);

  function confirm(s: Stop) {
    if (!open) return;
    if (open.kind === 'delivered') {
      const amount = parseMinor(cash.trim() === '' ? String(s.toCollectLbp) : cash, 'LBP');
      if (amount === null) return setError(t('Type the cash you collected in whole lira, for example 250,000.'));
      send.mutate({ id: s.id, body: { outcome: 'delivered', cashLbp: amount } });
    } else {
      if (reason.trim().length < 3) return setError(t('Say why it could not be delivered.'));
      send.mutate({ id: s.id, body: { outcome: 'failed', reason: reason.trim() } });
    }
  }

  return (
    <section className="card stack" data-testid="driver-section">
      <h2>{t('My deliveries')}</h2>
      {list.isLoading ? (
        <p className="muted">{t('Loading…')}</p>
      ) : stops.length === 0 ? (
        <p className="muted">{t('Nothing is out with you right now.')}</p>
      ) : (
        <>
          <p className="muted">{t('{n} to deliver.', { n: waiting.length })}</p>
          {stops.map((s) => (
            <article key={s.id} className="card stack" data-testid="driver-stop">
              <p>
                <strong>{t('Order {n}', { n: s.id })}</strong> · {s.customerName}
              </p>
              <p>
                {s.zone}: {s.address}
                {s.note ? ` — ${s.note}` : ''}
              </p>
              <p className="row">
                <a className="btn" href={`tel:${s.phone.replace(/[^0-9+]/g, '')}`}>
                  {t('Call')} <span className="num">{s.phone}</span>
                </a>
                <a
                  className="btn"
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.address}, ${s.zone}`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('Open in maps')}
                </a>
              </p>
              <p>
                {t('Collect in cash')}: <strong data-testid="driver-collect">{lbp(s.toCollectLbp)}</strong>
              </p>
              {s.report ? (
                <p className="banner ok" data-testid="driver-reported">
                  {s.report.outcome === 'delivered'
                    ? t('You reported: delivered, {amount} collected. The shop will settle it.', { amount: lbp(s.report.cashLbp) })
                    : t('You reported: could not deliver ({reason}). The shop will settle it.', { reason: s.report.reason ?? '' })}
                </p>
              ) : open?.id === s.id ? (
                <div className="stack">
                  {open.kind === 'delivered' ? (
                    <label className="field">
                      {t('Cash collected (L.L.)')}
                      <input
                        className="num"
                        inputMode="numeric"
                        value={cash}
                        placeholder={String(s.toCollectLbp)}
                        onChange={(e) => setCash(e.target.value)}
                        data-testid="driver-cash"
                      />
                    </label>
                  ) : (
                    <label className="field">
                      {t('Why could it not be delivered?')}
                      <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} data-testid="driver-reason" />
                    </label>
                  )}
                  {error && (
                    <div className="banner warn" role="alert">
                      {error}
                    </div>
                  )}
                  <div className="row">
                    <button className="btn primary" disabled={send.isPending} onClick={() => confirm(s)} data-testid="driver-confirm">
                      {t('Send my report')}
                    </button>
                    <button className="btn" onClick={() => (setOpen(null), setError(''))}>
                      {t('Cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="row">
                  <button
                    className="btn primary"
                    onClick={() => (setOpen({ id: s.id, kind: 'delivered' }), setCash(''), setError(''))}
                    data-testid="driver-delivered"
                  >
                    {t('Delivered, cash collected')}
                  </button>
                  <button
                    className="btn danger"
                    onClick={() => (setOpen({ id: s.id, kind: 'failed' }), setReason(''), setError(''))}
                    data-testid="driver-failed"
                  >
                    {t('Could not deliver')}
                  </button>
                </div>
              )}
            </article>
          ))}
        </>
      )}
    </section>
  );
}
