import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, get, patch, post } from '../lib/api';
import { ago, lbp, parseMinor } from '../lib/format';
import { useT } from '../lib/lang';
import { canCatalog, isAdmin, type Me } from '../lib/session';

type Link = { connected: boolean; codePending: boolean; enrolledAt: string | null; lastSeenAt: string | null };
type Branch = { id: number; name: string; kind: 'sale' | 'stock'; active: boolean };
type Zone = { id: number; name: string; branchId: number; branchName: string | null; feeLbp: number; minOrderLbp: number; active: boolean };
type Bucket = { name: string; placed: number; delivered: number; failed: number; cancelled: number; open: number; salesLbp: number };
type Report = {
  totals: {
    placed: number;
    delivered: number;
    failed: number;
    cancelled: number;
    cancelledByCustomer: number;
    cancelledByShop: number;
    open: number;
    salesLbp: number;
    averageOrderLbp: number;
    averageMinutesToDeliver: number | null;
    fillPercent: number | null;
    cashVarianceLbp: number;
  };
  byBranch: Bucket[];
  byZone: Bucket[];
  byDriver: { name: string; delivered: number; failed: number; cashCountedLbp: number; cashVarianceLbp: number }[];
};
type Driver = {
  id: number;
  employeeId: number;
  name: string;
  branchId: number;
  branchName: string | null;
  active: boolean;
  onTheRoad: number;
};
type Employee = { id: number; code: string; name: string; active: boolean };
type OrderRow = {
  driverName: string | null;
  cashVarianceLbp: number | null;
  id: number;
  status: string;
  toPayLbp: number;
  customerName: string;
  phone: string;
  zone: string;
  branchName: string;
  totalLbp: number;
  createdAt: string;
};
type OrderLine = { productId: number; name: string; qtyMilli: number; lineTotalLbp: number };
type OrderFull = OrderRow & {
  address: string;
  note: string | null;
  subtotalLbp: number;
  feeLbp: number;
  lines: OrderLine[];
  cancelledBy: string | null;
  saleRef: number | null;
  runId: number | null;
  driver: { id: number; name: string } | null;
  driverReport: { outcome: string; cashLbp: number; reason: string | null } | null;
  cashCountedLbp: number | null;
  picked: { productId: number; qtyMilli: number }[] | null;
  customer: { name: string; phone: string };
  zone: { name: string };
};

const when = (iso: string) => `${iso.slice(0, 10)} ${new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
const qty = (milli: number) => String(milli / 1000);

/**
 * The online shop at HQ (docs/22-marketplace.md): the link to the shop's program (a one-time code, shown once), the delivery zones (an area, the shop that
 * serves it, the fee and the smallest order) and the orders customers have placed. Placing orders is the customer's; fulfilling them is not built yet.
 */
export function OnlineShopPage({ me }: { me: Me }) {
  const t = useT();
  const admin = isAdmin(me);
  const canZones = canCatalog(me);
  const queryClient = useQueryClient();
  const link = useQuery({ queryKey: ['online-link'], queryFn: () => get<Link>('/online/link'), refetchInterval: 15_000 });
  const zones = useQuery({ queryKey: ['online-zones'], queryFn: () => get<{ data: Zone[] }>('/online/zones').then((r) => r.data) });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => get<{ data: Branch[] }>('/branches').then((r) => r.data) });
  const orders = useQuery({
    queryKey: ['online-orders'],
    queryFn: () => get<{ data: OrderRow[] }>('/online/orders').then((r) => r.data),
    refetchInterval: 30_000,
  });
  const [issued, setIssued] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [branchId, setBranchId] = useState('');
  const [fee, setFee] = useState('0');
  const [minimum, setMinimum] = useState('0');
  const [openOrder, setOpenOrder] = useState<number | null>(null);
  const drivers = useQuery({ queryKey: ['online-drivers'], queryFn: () => get<{ data: Driver[] }>('/online/drivers').then((r) => r.data) });
  const employees = useQuery({
    queryKey: ['employees-active'],
    enabled: admin,
    queryFn: () => get<{ data: Employee[] }>('/employees?active=true').then((r) => r.data),
  });
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const report = useQuery({
    queryKey: ['online-report', from, to],
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to,
    queryFn: () => get<Report>(`/online/reports?from=${from}&to=${to}`),
  });
  const [driverEmployee, setDriverEmployee] = useState('');
  const [driverBranch, setDriverBranch] = useState('');
  const detail = useQuery({
    queryKey: ['online-order', openOrder],
    enabled: openOrder !== null,
    queryFn: () => get<{ order: OrderFull }>(`/online/orders/${openOrder}`).then((r) => r.order),
  });
  const shops = (branches.data ?? []).filter((b) => b.kind === 'sale' && b.active);
  const STATUS: Record<string, string> = {
    placed: t('Placed'),
    accepted: t('Accepted by the shop'),
    ready: t('Packed'),
    out_for_delivery: t('Out for delivery'),
    delivered: t('Delivered'),
    failed: t('Delivery failed'),
    cancelled: t('Cancelled'),
  };
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : t('That could not be saved.'));
  const refresh = () =>
    Promise.all(
      ['online-link', 'online-zones', 'online-orders', 'online-drivers'].map((k) => queryClient.invalidateQueries({ queryKey: [k] })),
    );

  const newCode = useMutation({
    mutationFn: () => post<{ code: string; expiresAt: string }>('/online/link/code'),
    onSuccess: async (r) => {
      setError('');
      setIssued(r);
      await refresh();
    },
    onError: fail,
  });
  const unlink = useMutation({
    mutationFn: () => post<void>('/online/link/revoke'),
    onSuccess: async () => {
      setIssued(null);
      await refresh();
    },
    onError: fail,
  });
  const reset = () => {
    setEditing(null);
    setName('');
    setBranchId('');
    setFee('0');
    setMinimum('0');
  };
  const save = useMutation({
    mutationFn: (body: { name: string; branchId: number; feeLbp: number; minOrderLbp: number }) =>
      editing === null ? post<Zone>('/online/zones', body) : patch<Zone>(`/online/zones/${editing}`, body),
    onSuccess: async () => {
      setError('');
      reset();
      await refresh();
    },
    onError: fail,
  });
  const toggle = useMutation({
    mutationFn: (z: Zone) => patch<Zone>(`/online/zones/${z.id}`, { active: !z.active }),
    onSuccess: refresh,
    onError: fail,
  });

  const addDriver = useMutation({
    mutationFn: (body: { employeeId: number; branchId: number }) => post<Driver>('/online/drivers', body),
    onSuccess: async () => {
      setError('');
      setDriverEmployee('');
      setDriverBranch('');
      await refresh();
    },
    onError: fail,
  });
  const toggleDriver = useMutation({
    mutationFn: (d: Driver) => patch<Driver>(`/online/drivers/${d.id}`, { active: !d.active }),
    onSuccess: refresh,
    onError: fail,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const feeLbp = parseMinor(fee, 'LBP');
    const minOrderLbp = parseMinor(minimum, 'LBP');
    if (!name.trim()) return setError(t('Give the area a name.'));
    if (!branchId) return setError(t('Choose the shop that delivers to this area.'));
    if (feeLbp === null || minOrderLbp === null)
      return setError(t('Type the fee and the smallest order in whole lira, for example 50,000.'));
    setError('');
    save.mutate({ name: name.trim(), branchId: Number(branchId), feeLbp, minOrderLbp });
  }
  function edit(z: Zone) {
    setEditing(z.id);
    setName(z.name);
    setBranchId(String(z.branchId));
    setFee(String(z.feeLbp));
    setMinimum(String(z.minOrderLbp));
  }

  const l = link.data;
  return (
    <div className="stack">
      <h1>{t('Online shop')}</h1>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}

      <section className="card stack">
        <h2>{t('The shop’s link to HQ')}</h2>
        <p data-testid="market-link-state">
          {!l
            ? t('Loading…')
            : l.connected
              ? t('Linked. Last heard {when}.', { when: l.lastSeenAt ? ago(l.lastSeenAt) : t('never') })
              : l.codePending
                ? t('Waiting for the online shop program to use its code.')
                : t('Not linked yet.')}
        </p>
        {issued && (
          <div className="banner ok" data-testid="market-code">
            <p>{t('Give this code to whoever starts the online shop program. It works once, and it is not shown again.')}</p>
            <strong className="code">{issued.code}</strong>
            <p className="muted small">{t('It expires at {when}.', { when: when(issued.expiresAt) })}</p>
          </div>
        )}
        {admin && (
          <div className="row">
            <button className="btn" onClick={() => newCode.mutate()} disabled={newCode.isPending}>
              {l?.connected ? t('New link code') : t('Make a link code')}
            </button>
            {l?.connected && (
              <button
                className="btn danger"
                onClick={() =>
                  window.confirm(t('The online shop will stop working until it is linked again. Continue?')) && unlink.mutate()
                }
              >
                {t('Unlink the online shop')}
              </button>
            )}
          </div>
        )}
      </section>

      <section className="card stack">
        <h2>{t('Delivery areas')}</h2>
        <p className="muted small">
          {t(
            'A customer chooses an area. Its shop serves the order, delivery costs the fee, and the order must reach the smallest amount.',
          )}
        </p>
        {zones.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : (zones.data ?? []).length === 0 ? (
          <p className="muted">{t('No area yet. Customers cannot order until there is one.')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Area')}</th>
                  <th>{t('Shop')}</th>
                  <th className="num">{t('Delivery fee')}</th>
                  <th className="num">{t('Smallest order')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(zones.data ?? []).map((z) => (
                  <tr key={z.id} data-testid="zone-row">
                    <td>
                      {z.name} {!z.active && <span className="muted">({t('off')})</span>}
                    </td>
                    <td>{z.branchName}</td>
                    <td className="num">{lbp(z.feeLbp)}</td>
                    <td className="num">{lbp(z.minOrderLbp)}</td>
                    <td>
                      {canZones && (
                        <div className="row">
                          <button className="btn small" onClick={() => edit(z)}>
                            {t('Change')}
                          </button>
                          <button className="btn small" onClick={() => toggle.mutate(z)}>
                            {z.active ? t('Turn off') : t('Turn on')}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canZones && (
          <form className="stack" onSubmit={submit} data-testid="zone-form">
            <h3>{editing === null ? t('Add an area') : t('Change the area')}</h3>
            <label className="field">
              {t('Area name')}
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </label>
            <label className="field">
              {t('Shop that delivers')}
              <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">{t('Choose a shop')}</option>
                {shops.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t('Delivery fee (L.L.)')}
              <input className="num" inputMode="numeric" value={fee} onChange={(e) => setFee(e.target.value)} />
            </label>
            <label className="field">
              {t('Smallest order (L.L.)')}
              <input className="num" inputMode="numeric" value={minimum} onChange={(e) => setMinimum(e.target.value)} />
            </label>
            <div className="row">
              <button type="submit" className="btn primary" disabled={save.isPending}>
                {editing === null ? t('Add the area') : t('Save changes')}
              </button>
              {editing !== null && (
                <button type="button" className="btn" onClick={reset}>
                  {t('Cancel')}
                </button>
              )}
            </div>
          </form>
        )}
      </section>

      <section className="card stack">
        <h2>{t('Delivery drivers')}</h2>
        <p className="muted small">
          {t(
            'A driver is an employee (made under People, with a sign-in) who delivers for one shop. The shop’s manager chooses the driver when an order goes out; the driver reports on his phone and the shop settles the cash.',
          )}
        </p>
        {(drivers.data ?? []).length === 0 ? (
          <p className="muted">{t('No driver yet.')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Driver')}</th>
                  <th>{t('Shop')}</th>
                  <th className="num">{t('Out now')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(drivers.data ?? []).map((d) => (
                  <tr key={d.id} data-testid="driver-row">
                    <td>
                      {d.name} {!d.active && <span className="muted">({t('off')})</span>}
                    </td>
                    <td>{d.branchName}</td>
                    <td className="num">{d.onTheRoad}</td>
                    <td>
                      {admin && (
                        <button className="btn small" onClick={() => toggleDriver.mutate(d)}>
                          {d.active ? t('Turn off') : t('Turn on')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {admin && (
          <form
            className="stack"
            data-testid="driver-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!driverEmployee || !driverBranch) return setError(t('Choose the employee and the shop.'));
              addDriver.mutate({ employeeId: Number(driverEmployee), branchId: Number(driverBranch) });
            }}
          >
            <h3>{t('Make an employee a driver')}</h3>
            <label className="field">
              {t('Employee')}
              <select value={driverEmployee} onChange={(e) => setDriverEmployee(e.target.value)}>
                <option value="">{t('Choose an employee')}</option>
                {(employees.data ?? []).map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.code})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t('Shop that he delivers for')}
              <select value={driverBranch} onChange={(e) => setDriverBranch(e.target.value)}>
                <option value="">{t('Choose a shop')}</option>
                {shops.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <button type="submit" className="btn primary" disabled={addDriver.isPending}>
                {t('Make a driver')}
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="card stack" data-testid="online-report">
        <h2>{t('Online shop report')}</h2>
        <div className="row">
          <label className="field">
            {t('From')}
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            {t('To')}
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        {report.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : !report.data ? (
          <p className="muted">{t('Choose a period.')}</p>
        ) : (
          <>
            <div className="tiles">
              <div className="tile">
                <span className="muted">{t('Orders placed')}</span>
                <strong data-testid="rep-placed">{report.data.totals.placed}</strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Delivered')}</span>
                <strong data-testid="rep-delivered">{report.data.totals.delivered}</strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Delivery failed')}</span>
                <strong>{report.data.totals.failed}</strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Cancelled by the customer / by the shop')}</span>
                <strong>
                  {report.data.totals.cancelledByCustomer} / {report.data.totals.cancelledByShop}
                </strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Sales collected')}</span>
                <strong data-testid="rep-sales">{lbp(report.data.totals.salesLbp)}</strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Average order')}</span>
                <strong>{lbp(report.data.totals.averageOrderLbp)}</strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Order to delivery')}</span>
                <strong>
                  {report.data.totals.averageMinutesToDeliver === null
                    ? '–'
                    : t('{n} min', { n: report.data.totals.averageMinutesToDeliver })}
                </strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Of what was ordered, packed')}</span>
                <strong>{report.data.totals.fillPercent === null ? '–' : `${report.data.totals.fillPercent}%`}</strong>
              </div>
              <div className="tile">
                <span className="muted">{t('Cash difference at settlement')}</span>
                <strong>{lbp(report.data.totals.cashVarianceLbp)}</strong>
              </div>
            </div>
            {(
              [
                [t('By shop'), report.data.byBranch],
                [t('By area'), report.data.byZone],
              ] as const
            ).map(([title, rows]) =>
              rows.length === 0 ? null : (
                <div className="scroll" key={title}>
                  <table>
                    <thead>
                      <tr>
                        <th>{title}</th>
                        <th className="num">{t('Placed')}</th>
                        <th className="num">{t('Delivered')}</th>
                        <th className="num">{t('Delivery failed')}</th>
                        <th className="num">{t('Cancelled')}</th>
                        <th className="num">{t('Sales collected')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((b) => (
                        <tr key={b.name}>
                          <td>{b.name}</td>
                          <td className="num">{b.placed}</td>
                          <td className="num">{b.delivered}</td>
                          <td className="num">{b.failed}</td>
                          <td className="num">{b.cancelled}</td>
                          <td className="num">{lbp(b.salesLbp)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ),
            )}
            {report.data.byDriver.length > 0 && (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{t('Driver')}</th>
                      <th className="num">{t('Delivered')}</th>
                      <th className="num">{t('Delivery failed')}</th>
                      <th className="num">{t('Cash counted')}</th>
                      <th className="num">{t('Difference')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.data.byDriver.map((d) => (
                      <tr key={d.name}>
                        <td>{d.name}</td>
                        <td className="num">{d.delivered}</td>
                        <td className="num">{d.failed}</td>
                        <td className="num">{lbp(d.cashCountedLbp)}</td>
                        <td className="num">{lbp(d.cashVarianceLbp)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card stack">
        <h2>{t('Orders')}</h2>
        <p className="muted small">
          {t(
            'Orders customers placed online. The shop that serves the area accepts, packs and delivers them at its own till screen (Online orders).',
          )}
        </p>
        {orders.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : (orders.data ?? []).length === 0 ? (
          <p className="muted">{t('No online order yet.')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('No.')}</th>
                  <th>{t('Placed')}</th>
                  <th>{t('Customer')}</th>
                  <th>{t('Area')}</th>
                  <th className="num">{t('Total')}</th>
                  <th>{t('State')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(orders.data ?? []).map((o) => (
                  <tr key={o.id} data-testid="order-row">
                    <td>{o.id}</td>
                    <td className="muted">{when(o.createdAt)}</td>
                    <td>
                      {o.customerName} <span className="muted">{o.phone}</span>
                    </td>
                    <td>
                      {o.zone} <span className="muted">({o.branchName})</span>
                    </td>
                    <td className="num">{lbp(o.toPayLbp)}</td>
                    <td>
                      {STATUS[o.status] ?? o.status}
                      {o.driverName && <span className="muted"> · {o.driverName}</span>}
                    </td>
                    <td>
                      <button className="btn small" onClick={() => setOpenOrder(openOrder === o.id ? null : o.id)}>
                        {openOrder === o.id ? t('Hide') : t('Lines')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {openOrder !== null && detail.data && (
          <div className="card stack" data-testid="order-detail">
            <p>
              <strong>{detail.data.customer.name}</strong> <span className="muted">{detail.data.customer.phone}</span>
            </p>
            <p>
              {detail.data.address}
              {detail.data.note ? ` — ${detail.data.note}` : ''}
            </p>
            {detail.data.driver && (
              <p data-testid="order-driver">
                {t('Driver')}: <strong>{detail.data.driver.name}</strong>
                {detail.data.runId ? ` · ${t('Run {n}', { n: detail.data.runId })}` : ''}
                {detail.data.driverReport &&
                  ` · ${
                    detail.data.driverReport.outcome === 'delivered'
                      ? t('reported delivered, {amount} collected', { amount: lbp(detail.data.driverReport.cashLbp) })
                      : t('reported failed: {reason}', { reason: detail.data.driverReport.reason ?? '' })
                  }`}
                {detail.data.cashCountedLbp !== null &&
                  ` · ${t('the shop counted {amount}', { amount: lbp(detail.data.cashCountedLbp) })}${
                    detail.data.cashVarianceLbp ? ` (${detail.data.cashVarianceLbp > 0 ? '+' : ''}${lbp(detail.data.cashVarianceLbp)})` : ''
                  }`}
              </p>
            )}
            <table>
              <tbody>
                {detail.data.lines.map((ln) => (
                  <tr key={ln.productId}>
                    <td>{ln.name}</td>
                    <td className="num">× {qty(ln.qtyMilli)}</td>
                    <td className="num">{lbp(ln.lineTotalLbp)}</td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={2}>{t('Delivery fee')}</td>
                  <td className="num">{lbp(detail.data.feeLbp)}</td>
                </tr>
                <tr>
                  <td colSpan={2}>
                    <strong>{t('Total (to collect in cash)')}</strong>
                  </td>
                  <td className="num">
                    <strong>{lbp(detail.data.toPayLbp)}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
