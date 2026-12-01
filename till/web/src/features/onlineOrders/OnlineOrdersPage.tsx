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
type Driver = { id: number; name: string; active: boolean; ordersOut: number };
type DriverReport = { outcome: string; cashLbp: number; reason: string | null; at: string };
type RunOrder = {
  id: number;
  state: State;
  customerName: string;
  toPayLbp: number;
  driverReport: DriverReport | null;
  cashCountedLbp: number | null;
  cashVarianceLbp: number | null;
};
type Run = {
  id: number;
  driver: string | null;
  createdAt: string;
  closed: boolean;
  orders: RunOrder[];
  dueLbp: number;
  countedLbp: number;
  varianceLbp: number;
};
type Order = Row & {
  runId: number | null;
  driver: { id: number; name: string } | null;
  driverReport: DriverReport | null;
  cashCountedLbp: number | null;
  cashVarianceLbp: number | null;
  note: string | null;
  feeLbp: number;
  cancelledByCustomer: boolean;
  reason: string | null;
  sale: { id: number; ref: number | null } | null;
  lines: Line[];
};
type List = { data: Row[]; counts: Record<string, number> };

const FILTERS = ['open', 'runs', 'delivered', 'failed', 'cancelled'] as const;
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
  const [picked, setPicked] = useState<number[]>([]);
  const [runDriver, setRunDriver] = useState('');
  const [runBusy, setRunBusy] = useState(false);
  const [runError, setRunError] = useState('');
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['online-orders', filter],
    enabled: filter !== 'runs',
    queryFn: () => get<List>(`/online-orders?state=${filter}`),
    refetchInterval: 15_000,
  });
  const drivers = useQuery({ queryKey: ['online-drivers'], queryFn: () => get<{ data: Driver[] }>('/drivers').then((r) => r.data) });
  const activeDrivers = (drivers.data ?? []).filter((d) => d.active);
  async function sendRun() {
    setRunBusy(true);
    setRunError('');
    try {
      await post('/online-orders/runs', { orderIds: picked, driverId: runDriver ? Number(runDriver) : null });
      toast.success(t('{n} orders are out for delivery. The goods have left the shelf.', { n: picked.length }));
      setPicked([]);
      await Promise.all(
        ['online-orders', 'online-order', 'online-runs', 'alerts', 'online-drivers'].map((k) =>
          queryClient.invalidateQueries({ queryKey: [k] }),
        ),
      );
    } catch (e) {
      setRunError(e instanceof ApiError ? e.message : t('That did not work. Try again.'));
    } finally {
      setRunBusy(false);
    }
  }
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
            {f === 'open'
              ? t('Open')
              : f === 'runs'
                ? t('Runs')
                : f === 'delivered'
                  ? t('Delivered')
                  : f === 'failed'
                    ? t('Failed')
                    : t('Cancelled')}
          </button>
        ))}
      </div>
      {filter === 'runs' ? (
        <RunsList onOpen={setOpenId} />
      ) : list.isLoading ? (
        <p className="muted">{t('Loading…')}</p>
      ) : list.isError ? (
        <div className="banner warn" role="alert">
          {t('The orders could not be loaded.')}
        </div>
      ) : rows.length === 0 ? (
        <div className="card empty">{t('No orders here.')}</div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {picked.length > 0 && (
            <div className="card toolbar" data-testid="run-bar">
              <strong>{t('{n} packed orders chosen', { n: picked.length })}</strong>
              <label className="field" style={{ margin: 0 }}>
                {t('Driver')}
                <select value={runDriver} onChange={(e) => setRunDriver(e.target.value)} data-testid="run-driver">
                  <option value="">{t('No driver named')}</option>
                  {activeDrivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn primary" disabled={runBusy} onClick={() => void sendRun()} data-testid="send-run">
                {t('Send them out together')}
              </button>
              {runError && (
                <span className="banner warn" role="alert">
                  {runError}
                </span>
              )}
            </div>
          )}
          {rows.map((o) => (
            <article key={o.id} className="card" data-testid="online-order">
              <div className="toolbar">
                {o.state === 'ready' && (
                  <input
                    type="checkbox"
                    aria-label={t('Choose order {n} for a run', { n: o.id })}
                    checked={picked.includes(o.id)}
                    onChange={(e) => setPicked(e.target.checked ? [...picked, o.id] : picked.filter((x) => x !== o.id))}
                  />
                )}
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
  const [driver, setDriver] = useState('');
  const [cash, setCash] = useState('');
  const drivers = useQuery({ queryKey: ['online-drivers'], queryFn: () => get<{ data: Driver[] }>('/drivers').then((r) => r.data) });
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
      {o.driver && (
        <p data-testid="order-driver">
          {t('Driver')}: <strong>{o.driver.name}</strong>
          {o.runId ? ` · ${t('Run {n}', { n: o.runId })}` : ''}
        </p>
      )}
      {o.driverReport && (
        <div className="banner ok" data-testid="driver-report">
          {o.driverReport.outcome === 'delivered'
            ? t('The driver reports: delivered, {amount} collected. Count the cash, then record it.', {
                amount: fmtLbp(o.driverReport.cashLbp),
              })
            : t('The driver reports: could not deliver ({reason}).', { reason: o.driverReport.reason ?? '' })}
        </div>
      )}
      {o.cashCountedLbp !== null && (
        <p data-testid="cash-counted">
          {t('Cash counted: {amount}', { amount: fmtLbp(o.cashCountedLbp) })}
          {o.cashVarianceLbp ? ` (${o.cashVarianceLbp > 0 ? '+' : ''}${fmtLbp(o.cashVarianceLbp)})` : ''}
        </p>
      )}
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
          <>
            <label className="field" style={{ margin: 0 }}>
              {t('Driver')}
              <select value={driver} onChange={(e) => setDriver(e.target.value)} data-testid="dispatch-driver">
                <option value="">{t('No driver named')}</option>
                {(drivers.data ?? [])
                  .filter((d) => d.active)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
            </label>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() =>
                void step('dispatch', { driverId: driver ? Number(driver) : null }, t('Out for delivery. The goods have left the shelf.'))
              }
            >
              {t('Send it out')}
            </button>
          </>
        )}
        {o.state === 'out_for_delivery' && (
          <>
            <label className="field" style={{ margin: 0 }}>
              {t('Cash you counted (L.L.)')}
              <input
                className="num"
                inputMode="numeric"
                placeholder={String(o.toPayLbp)}
                value={cash}
                onChange={(e) => setCash(e.target.value)}
                data-testid="cash-input"
                style={{ width: 140 }}
              />
            </label>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                const typed = cash.replace(/[,\s]/g, '');
                if (typed !== '' && !/^\d+$/.test(typed)) return setError(t('Type the cash you counted in whole lira.'));
                void step('deliver', typed === '' ? {} : { cashCountedLbp: Number(typed) }, t('Delivered. The cash is in this till.'));
              }}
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

/** The latest runs: who took what, what each driver reported, what was due and what the shop counted. */
function RunsList({ onOpen }: { onOpen: (id: number) => void }) {
  const t = useT();
  const q = useQuery({
    queryKey: ['online-runs'],
    queryFn: () => get<{ data: Run[] }>('/online-orders/runs').then((r) => r.data),
    refetchInterval: 15_000,
  });
  const runs = q.data ?? [];
  if (q.isLoading) return <p className="muted">{t('Loading…')}</p>;
  if (runs.length === 0) return <div className="card empty">{t('No delivery runs yet.')}</div>;
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {runs.map((r) => (
        <article key={r.id} className="card" data-testid="run">
          <div className="toolbar">
            <strong>{t('Run {n}', { n: r.id })}</strong>
            <span className={`chip ${r.closed ? 'ok' : 'warn'}`}>{r.closed ? t('Settled') : t('Out')}</span>
            <span>{r.driver ?? t('No driver named')}</span>
            <span className="muted">{clock(r.createdAt)}</span>
            <span className="grow" />
            <span className="num" data-testid="run-cash">
              {t('Due {due} · counted {counted}', { due: fmtLbp(r.dueLbp), counted: fmtLbp(r.countedLbp) })}
              {r.closed && r.varianceLbp !== 0 ? ` (${r.varianceLbp > 0 ? '+' : ''}${fmtLbp(r.varianceLbp)})` : ''}
            </span>
          </div>
          <table>
            <tbody>
              {r.orders.map((o) => (
                <tr key={o.id}>
                  <td>{t('Order {n}', { n: o.id })}</td>
                  <td>{o.customerName}</td>
                  <td>
                    <StateWord state={o.state} />
                  </td>
                  <td>
                    {o.driverReport
                      ? o.driverReport.outcome === 'delivered'
                        ? t('Driver: delivered, {amount}', { amount: fmtLbp(o.driverReport.cashLbp) })
                        : t('Driver: could not deliver')
                      : ''}
                  </td>
                  <td className="num">{fmtLbp(o.toPayLbp)}</td>
                  <td>
                    <button className="btn small" onClick={() => onOpen(o.id)}>
                      {t('Open the order')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </article>
      ))}
    </div>
  );
}
