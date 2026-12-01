import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, post, problemText, setToken } from '../lib/api';
import { solve, type Challenge } from '../lib/pow';
import { lbp, qty, statusText, when } from '../lib/format';
import { useT } from '../lib/i18n';
import { setCustomer, useStore, type Customer } from '../lib/store';

type Session = { customer: Customer; token: string };

/** Sign in or create an account: a phone number and a password. */
export function AccountPage() {
  const t = useT();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { customer } = useStore();
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // only a page of this shop may be asked for, never another address
  const next = params.get('next');
  const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';

  useEffect(() => {
    // sent here to sign in (a `next` page was asked for): go on to it. Someone who opened their account page on purpose stays on it.
    if (customer && next) nav(target, { replace: true });
  }, [customer, nav, target, next]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (mode === 'up' && name.trim().length < 2) return setError(t('Type your name.'));
    if (password.length < (mode === 'up' ? 8 : 1)) return setError(t('Use at least 8 characters for the password.'));
    setBusy(true);
    try {
      let challenge: unknown;
      if (mode === 'up') {
        // The check that this is a person and not a robot: a small puzzle solved here, in the browser (docs/22 §11). Nothing about the customer is sent for it.
        const c = await get<{ enabled: boolean; challenge: Challenge | null }>('/auth/challenge');
        if (c.enabled && c.challenge) challenge = await solve(c.challenge);
      }
      const r = await post<Session>(
        mode === 'up' ? '/auth/signup' : '/auth/login',
        mode === 'up' ? { name: name.trim(), phone: phone.trim(), password, challenge } : { phone: phone.trim(), password },
      );
      setToken(r.token);
      setCustomer(r.customer);
    } catch (err) {
      setError(problemText(err));
    } finally {
      setBusy(false);
    }
  }

  if (customer) return <AccountHome customer={customer} />;
  return (
    <main className="page narrow">
      <h1>{mode === 'in' ? t('Sign in') : t('Create an account')}</h1>
      <form className="card stack" onSubmit={submit} data-testid="auth-form">
        {mode === 'up' && (
          <label className="field">
            {t('Your name')}
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} />
          </label>
        )}
        <label className="field">
          {t('Phone number')}
          <input
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            autoComplete="tel"
            maxLength={40}
            dir="ltr"
          />
        </label>
        <label className="field">
          {t('Password')}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
            maxLength={200}
          />
        </label>
        {error && (
          <p className="banner warn" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary big" type="submit" disabled={busy}>
          {busy && mode === 'up' ? t('Checking that you are not a robot…') : mode === 'in' ? t('Sign in') : t('Create the account')}
        </button>
        <button type="button" className="link" onClick={() => (setMode(mode === 'in' ? 'up' : 'in'), setError(''))}>
          {mode === 'in' ? t('New here? Create an account') : t('Already have an account? Sign in')}
        </button>
      </form>
    </main>
  );
}

function AccountHome({ customer }: { customer: Customer }) {
  const t = useT();
  const nav = useNavigate();
  async function out() {
    await post('/auth/logout').catch(() => undefined);
    setToken(null);
    setCustomer(null);
    nav('/');
  }
  const [current, setCurrent] = useState('');
  const [fresh, setFresh] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function change(e: FormEvent) {
    e.preventDefault();
    setMessage('');
    setError('');
    if (fresh.length < 8) return setError(t('Use at least 8 characters for the password.'));
    try {
      await post('/me/password', { current, password: fresh });
      setCurrent('');
      setFresh('');
      setMessage(t('Your password was changed. You were signed out of your other devices.'));
    } catch (err) {
      setError(problemText(err));
    }
  }
  return (
    <main className="page narrow">
      <h1>{t('Your account')}</h1>
      <section className="card stack">
        <p>
          <strong>{customer.name}</strong> <span className="muted">{customer.phone}</span>
        </p>
        <Link className="btn" to="/orders">
          {t('My orders')}
        </Link>
        <button className="btn" onClick={() => void out()} data-testid="sign-out">
          {t('Sign out')}
        </button>
      </section>
      <form className="card stack" onSubmit={change} data-testid="password-form">
        <h2>{t('Change your password')}</h2>
        <label className="field">
          {t('Current password')}
          <input
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            autoComplete="current-password"
            maxLength={200}
          />
        </label>
        <label className="field">
          {t('New password')}
          <input type="password" value={fresh} onChange={(e) => setFresh(e.target.value)} autoComplete="new-password" maxLength={200} />
        </label>
        {error && (
          <p className="banner warn" role="alert">
            {error}
          </p>
        )}
        {message && <p className="banner ok">{message}</p>}
        <button className="btn" type="submit">
          {t('Change the password')}
        </button>
      </form>
    </main>
  );
}

type Order = {
  id: number;
  status: string;
  cancelledBy: string | null;
  toPayLbp: number;
  picked: { productId: number; qtyMilli: number }[] | null;
  zone: { name: string };
  address: string;
  note: string | null;
  subtotalLbp: number;
  feeLbp: number;
  totalLbp: number;
  createdAt: string;
  lines: { productId: number; name: string; qtyMilli: number; lineTotalLbp: number }[];
  events: { type: string; at: string }[];
};

export function OrdersPage() {
  const t = useT();
  const { customer } = useStore();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!customer) return;
    get<{ data: Order[] }>('/orders')
      .then((r) => setOrders(r.data))
      .catch((e) => setError(problemText(e)));
  }, [customer]);
  if (!customer)
    return (
      <main className="page">
        <Link className="btn primary" to="/account?next=/orders">
          {t('Sign in')}
        </Link>
      </main>
    );
  return (
    <main className="page">
      <h1>{t('My orders')}</h1>
      {error && (
        <p className="banner warn" role="alert">
          {error}
        </p>
      )}
      {orders?.length === 0 && <p className="muted">{t('You have not ordered yet.')}</p>}
      <ul className="list">
        {orders?.map((o) => (
          <li key={o.id}>
            <Link className="card choice" to={`/orders/${o.id}`} data-testid="order-link">
              <strong>{t('Order {n}', { n: o.id })}</strong>
              <span className="muted small">
                {when(o.createdAt)} · {statusText(o.status, o.cancelledBy)} · {lbp(o.toPayLbp)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}

const packedMilli = (o: Order, productId: number): number => o.picked?.find((p) => p.productId === productId)?.qtyMilli ?? 0;

export function OrderPage() {
  const t = useT();
  const { id } = useParams();
  const { customer } = useStore();
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    get<{ order: Order }>(`/orders/${id}`)
      .then((r) => setOrder(r.order))
      .catch((e) => setError(problemText(e)));
  useEffect(() => {
    if (customer) void load();
  }, [id, customer]);
  // While the order is on its way the page asks again every 20 seconds, and, if the customer allowed it, the browser says when the state changes. Nothing
  // is sent to any outside service: the check and the notice both happen in this page (docs/22 §11).
  const [watching, setWatching] = useState(() => typeof Notification !== 'undefined' && Notification.permission === 'granted');
  const last = useRef<string | null>(null);
  const live = !!order && !['delivered', 'failed', 'cancelled'].includes(order.status);
  useEffect(() => {
    if (!customer || !live) return;
    const h = setInterval(() => void load(), 20_000);
    return () => clearInterval(h);
  }, [customer, live, id]);
  useEffect(() => {
    if (!order) return;
    if (
      last.current !== null &&
      last.current !== order.status &&
      watching &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    )
      new Notification(t('Order {n}', { n: order.id }), { body: statusText(order.status, order.cancelledBy) });
    last.current = order.status;
  }, [order?.status]);
  async function allowNotices() {
    if (typeof Notification === 'undefined') return;
    const answer = await Notification.requestPermission();
    setWatching(answer === 'granted');
  }
  async function cancel() {
    if (!window.confirm(t('Cancel this order?'))) return;
    setBusy(true);
    try {
      const r = await post<{ order: Order }>(`/orders/${id}/cancel`);
      setOrder(r.order);
      setError('');
    } catch (e) {
      setError(problemText(e));
    } finally {
      setBusy(false);
    }
  }
  if (!customer)
    return (
      <main className="page">
        <Link className="btn primary" to={`/account?next=/orders/${id}`}>
          {t('Sign in')}
        </Link>
      </main>
    );
  return (
    <main className="page">
      {error && (
        <p className="banner warn" role="alert">
          {error}
        </p>
      )}
      {order && (
        <>
          <h1>{t('Order {n}', { n: order.id })}</h1>
          <p className="banner ok" data-testid="order-status">
            {statusText(order.status, order.cancelledBy)}
          </p>
          <section className="card stack">
            <p>
              {t('Delivery to {area}', { area: order.zone.name })}: {order.address}
              {order.note ? ` — ${order.note}` : ''}
            </p>
            <ul className="list" data-testid="order-lines">
              {order.lines.map((l) => (
                <li key={l.productId} className="row between">
                  <span>
                    {l.name} × {qty(l.qtyMilli)}
                    {order.picked && packedMilli(order, l.productId) !== l.qtyMilli && (
                      <span className="muted small">
                        {' '}
                        {packedMilli(order, l.productId) === 0
                          ? t('(not available, not included)')
                          : t('(only {n} packed)', { n: qty(packedMilli(order, l.productId)) })}
                      </span>
                    )}
                  </span>
                  <span className="num">{lbp(l.lineTotalLbp)}</span>
                </li>
              ))}
              <li className="row between">
                <span>{t('Delivery')}</span>
                <span className="num">{lbp(order.feeLbp)}</span>
              </li>
              <li className="row between">
                <strong>{t('Total, cash on delivery')}</strong>
                <strong className="num" data-testid="order-total">
                  {lbp(order.toPayLbp)}
                </strong>
              </li>
            </ul>
          </section>
          {live && typeof Notification !== 'undefined' && !watching && Notification.permission !== 'denied' && (
            <button className="btn" onClick={() => void allowNotices()} data-testid="allow-notices">
              {t('Tell me when my order changes')}
            </button>
          )}
          {order.status === 'placed' && (
            <button className="btn danger" disabled={busy} onClick={() => void cancel()} data-testid="cancel-order">
              {t('Cancel the order')}
            </button>
          )}
        </>
      )}
    </main>
  );
}
