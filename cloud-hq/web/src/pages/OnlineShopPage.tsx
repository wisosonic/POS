import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, get, patch, post } from '../lib/api';
import { ago, lbp, parseMinor } from '../lib/format';
import { useT } from '../lib/lang';
import { canCatalog, isAdmin, type Me } from '../lib/session';

type Link = { connected: boolean; codePending: boolean; enrolledAt: string | null; lastSeenAt: string | null };
type Branch = { id: number; name: string; kind: 'sale' | 'stock'; active: boolean };
type Zone = { id: number; name: string; branchId: number; branchName: string | null; feeLbp: number; minOrderLbp: number; active: boolean };
type OrderRow = {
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
    Promise.all(['online-link', 'online-zones', 'online-orders'].map((k) => queryClient.invalidateQueries({ queryKey: [k] })));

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
                    <td>{STATUS[o.status] ?? o.status}</td>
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
