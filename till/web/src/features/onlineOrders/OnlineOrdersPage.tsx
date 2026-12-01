import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { ApiError, get, post } from '../../lib/api';
import { fmtLbp } from '../../lib/money';
import { useT } from '../../store/lang';
import { toast } from '../../store/toast';

// Online orders at the shop (docs/22 §9, P9b). HQ sends the orders customers placed for this shop's area; a manager accepts one (through HQ), packs what is
// really there, sends it out (the goods leave the shelf), and records the delivery (the cash becomes a sale in this till's open register) or its failure.
// The server decides every figure: prices are the ones the customer was quoted, only what was packed is charged.

type State = 'new' | 'accepted' | 'ready' | 'out_for_delivery' | 'delivered' | 'failed' | 'cancelled';
type Row = {
  id: number;
  state: State;
  customerName: string;
  phone: string;
  zone: string;
  address: string;
  itemCount: number;
  totalLbp: number;
  toPayLbp: number;
  createdAt: string;
};
type Line = { productId: number; name: string; qty: string; qtyMilli: number; lineTotalLbp: number; packedQty: string | null };
type Order = Row & {
  note: string | null;
  feeLbp: number;
  cancelledByCustomer: boolean;
  reason: string | null;
  sale: { id: number; ref: number | null } | null;
  lines: Line[];
};
type List = { data: Row[]; counts: Record<string, number> };

const FILTERS = ['open', 'delivered', 'failed', 'cancelled'] as const;
const TONE: Record<State, string> = {
  new: 'warn',
  accepted: 'warn',
  ready: 'warn',
  out_for_delivery: 'warn',
  delivered: 'ok',
  failed: 'danger',
  cancelled: 'danger',
};

export function StateWord({ state }: { state: State }) {
  const t = useT();
  const words: Record<State, string> = {
    new: t('New'),
    accepted: t('Accepted'),
    ready: t('Packed'),
    out_for_delivery: t('Out for delivery'),
    delivered: t('Delivered'),
    failed: t('Failed'),
    cancelled: t('Cancelled'),
  };
  return (
    <span className={`chip ${TONE[state]}`} data-testid="order-state" data-state={state}>
      {words[state]}
    </span>
  );
}

const clock = (iso: string) => `${iso.slice(0, 10)} ${new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

export function OnlineOrdersPage() {
  const t = useT();
  const [filter, setFilter] = useState('open');
  const [openId, setOpenId] = useState<number | null>(null);
  const list = useQuery({
    queryKey: ['online-orders', filter],
    queryFn: () => get<List>(`/online-orders?state=${filter}`),
    refetchInterval: 15_000,
  });
  const rows = list.data?.data ?? [];
  const counts = list.data?.counts ?? {};
  const fresh = counts.new ?? 0;

  return (
    <main className="page">
      <h1>
        <Icon name="purchases" size={26} />
        {t('Online orders')}
      </h1>
      <p className="muted">{t('Orders customers placed on the online shop for this shop to deliver. Cash on delivery.')}</p>
      {fresh > 0 && filter === 'open' && (
        <div className="banner warn" role="status" data-testid="new-orders">
          {t('{n} new orders are waiting to be accepted.', { n: fresh })}
        </div>
      )}
      <div className="tabs" role="tablist" aria-label={t('Online orders')} style={{ maxWidth: 560 }}>
        {FILTERS.map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
            {f === 'open' ? t('Open') : f === 'delivered' ? t('Delivered') : f === 'failed' ? t('Failed') : t('Cancelled')}
          </button>
        ))}
      </div>
      {list.isLoading ? (
        <p className="muted">{t('Loading…')}</p>
      ) : list.isError ? (
        <div className="banner warn" role="alert">
          {t('The orders could not be loaded.')}
        </div>
      ) : rows.length === 0 ? (
        <div className="card empty">{t('No orders here.')}</div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {rows.map((o) => (
            <article key={o.id} className="card" data-testid="online-order">
              <div className="toolbar">
                <strong>{t('Order {n}', { n: o.id })}</strong>
                <StateWord state={o.state} />
                <span className="muted">{clock(o.createdAt)}</span>
                <span className="grow" />
                <strong className="num">{fmtLbp(o.toPayLbp)}</strong>
                <button className="btn" onClick={() => setOpenId(o.id)}>
                  {t('Open the order')}
                </button>
              </div>
              <p>
                {o.customerName} <span className="muted num">{o.phone}</span>
              </p>
              <p className="muted">
                {o.zone}: {o.address} · {t('{n} products', { n: o.itemCount })}
              </p>
            </article>
          ))}
        </div>
      )}
      {openId !== null && <OrderDialog id={openId} onClose={() => setOpenId(null)} />}
    </main>
  );
}

function OrderDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['online-order', id], queryFn: () => get<Order>(`/online-orders/${id}`), refetchInterval: 15_000 });
  const [packed, setPacked] = useState<Record<number, string>>({});
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState<'' | 'reject' | 'fail'>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const o = q.data;

  const refresh = () =>
    Promise.all(
      ['online-orders', 'online-order', 'register', 'alerts', 'cash-movements'].map((k) =>
        queryClient.invalidateQueries({ queryKey: [k] }),
      ),
    );

  async function step(path: string, body: object = {}, done?: string) {
    setBusy(true);
    setError('');
    try {
      await post(`/online-orders/${id}/${path}`, body);
      if (done) toast.success(done);
      setAsking('');
      setReason('');
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  if (!o)
    return (
      <Modal label={t('Order {n}', { n: id })} onClose={onClose} wide>
        <p className="muted">{q.isError ? t('The order could not be loaded.') : t('Loading…')}</p>
        <button className="btn" onClick={onClose}>
          {t('Close')}
        </button>
      </Modal>
    );

  const qtyOf = (l: Line) => packed[l.productId] ?? l.qty;
  const badQty = (l: Line) => {
    const v = qtyOf(l).trim();
    return !/^\d+(\.\d{1,3})?$/.test(v) || Number(v) > Number(l.qty);
  };
  const showPacked = o.state === 'accepted' || o.lines.some((l) => l.packedQty !== null);
  const anyPacked = o.lines.some((l) => !badQty(l) && Number(qtyOf(l)) > 0);

  return (
    <Modal label={t('Order {n}', { n: o.id })} onClose={onClose} wide>
      <div className="toolbar">
        <h2 style={{ margin: 0 }}>{t('Order {n}', { n: o.id })}</h2>
        <StateWord state={o.state} />
      </div>
      <p>
        <strong>{o.customerName}</strong> <span className="num">{o.phone}</span>
      </p>
      <p>
        {o.zone}: {o.address}
        {o.note ? ` — ${o.note}` : ''}
      </p>
      {o.cancelledByCustomer && <div className="banner warn">{t('The customer cancelled this order.')}</div>}
      {o.reason && (
        <div className="banner warn">
          {t('Reason')}: {o.reason}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th>{t('Product')}</th>
            <th className="num">{t('Ordered')}</th>
            <th className="num">{showPacked ? t('Packed') : ''}</th>
            <th className="num">{t('Price')}</th>
          </tr>
        </thead>
        <tbody>
          {o.lines.map((l) => (
            <tr key={l.productId} data-testid="order-line">
              <td>{l.name.trim()}</td>
              <td className="num">{l.qty}</td>
              <td className="num">
                {o.state === 'accepted' ? (
                  <input
                    inputMode="decimal"
                    aria-label={t('Quantity packed of {name}', { name: l.name.trim() })}
                    aria-invalid={badQty(l) || undefined}
                    value={qtyOf(l)}
                    onChange={(e) => setPacked({ ...packed, [l.productId]: e.target.value })}
                    style={{ width: 90, textAlign: 'end' }}
                  />
                ) : (
                  (l.packedQty ?? '')
                )}
              </td>
              <td className="num">{fmtLbp(l.lineTotalLbp)}</td>
            </tr>
          ))}
          <tr>
            <td colSpan={3}>{t('Delivery')}</td>
            <td className="num">{fmtLbp(o.feeLbp)}</td>
          </tr>
          <tr>
            <td colSpan={3}>
              <strong>{o.state === 'new' || o.state === 'accepted' ? t('Total') : t('To collect in cash')}</strong>
            </td>
            <td className="num">
              <strong data-testid="order-to-pay">{fmtLbp(o.toPayLbp)}</strong>
            </td>
          </tr>
        </tbody>
      </table>
      {o.state === 'accepted' && (
        <p className="muted">
          {t('Type what you really packed. A product you do not have is 0 and is not charged. You cannot pack more than was ordered.')}
        </p>
      )}
      {o.sale && <p className="muted">{t('Paid in cash. Receipt {ref}.', { ref: o.sale.ref ?? o.sale.id })}</p>}
      {error && (
        <div className="banner warn" role="alert" data-testid="order-error">
          {error}
        </div>
      )}
      {asking && (
        <label className="field">
          {asking === 'reject' ? t('Why can this order not be served?') : t('Why did the delivery fail?')}
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus />
        </label>
      )}
      <div className="toolbar">
        {o.state === 'new' && (
          <button className="btn primary" disabled={busy} onClick={() => void step('accept', {}, t('Accepted.'))}>
            {t('Accept the order')}
          </button>
        )}
        {o.state === 'accepted' && (
          <button
            className="btn primary"
            disabled={busy || !anyPacked || o.lines.some(badQty)}
            onClick={() =>
              void step('pack', { lines: o.lines.map((l) => ({ productId: l.productId, qty: qtyOf(l).trim() })) }, t('Packed and ready.'))
            }
          >
            {t('Packed: ready to go')}
          </button>
        )}
        {o.state === 'ready' && (
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => void step('dispatch', {}, t('Out for delivery. The goods have left the shelf.'))}
          >
            {t('Send it out')}
          </button>
        )}
        {o.state === 'out_for_delivery' && (
          <>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void step('deliver', {}, t('Delivered. The cash is in this till.'))}
              data-testid="deliver"
            >
              {t('Delivered: {amount} received', { amount: fmtLbp(o.toPayLbp) })}
            </button>
            <button
              className="btn danger"
              disabled={busy}
              onClick={() =>
                asking === 'fail'
                  ? reason.trim().length >= 3 &&
                    void step('fail', { reason: reason.trim() }, t('Marked as failed. The goods are back on the shelf.'))
                  : setAsking('fail')
              }
            >
              {asking === 'fail' ? t('Confirm: delivery failed') : t('Delivery failed')}
            </button>
          </>
        )}
        {(o.state === 'new' || o.state === 'accepted' || o.state === 'ready') && (
          <button
            className="btn danger"
            disabled={busy}
            onClick={() =>
              asking === 'reject'
                ? reason.trim().length >= 3 && void step('reject', { reason: reason.trim() }, t('The order was turned down.'))
                : setAsking('reject')
            }
          >
            {asking === 'reject' ? t('Confirm: turn it down') : t('Turn it down')}
          </button>
        )}
        <span className="grow" />
        <button className="btn" onClick={onClose}>
          {t('Close')}
        </button>
      </div>
      {o.state === 'out_for_delivery' && (
        <p className="muted">{t('Recording the delivery needs this till to have an open register: the cash goes into it.')}</p>
      )}
    </Modal>
  );
}
