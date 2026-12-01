import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, get, post, problemText } from '../lib/api';
import { lbp, qty } from '../lib/format';
import { useT } from '../lib/i18n';
import { clearCart, estimate, setQty, stepOf, useStore } from '../lib/store';
import { useEffect } from 'react';

type Short = { productId: number; name: string; availableMilli: number };
type Address = { id: number; label: string; text: string };

export function CartPage() {
  const t = useT();
  const { cart, zone, customer } = useStore();
  const goods = estimate(cart);
  const belowMinimum = zone !== null && goods < zone.minOrderLbp;
  if (cart.length === 0)
    return (
      <main className="page">
        <h1>{t('Your cart')}</h1>
        <p className="muted">{t('Your cart is empty.')}</p>
        <Link className="btn primary" to="/">
          {t('Start shopping')}
        </Link>
      </main>
    );
  return (
    <main className="page">
      <h1>{t('Your cart')}</h1>
      <ul className="list">
        {cart.map((l) => (
          <li key={l.productId} className="card cartline" data-testid="cart-line">
            <div className="grow">
              <strong>{l.name}</strong>
              <div className="muted small">
                {lbp(l.priceLbp)}
                {l.unit ? ` / ${l.unit}` : ''}
              </div>
            </div>
            <div className="stepper">
              <button aria-label={t('One less')} onClick={() => setQty(l.productId, l.qtyMilli - stepOf(l))}>
                −
              </button>
              <span>{qty(l.qtyMilli)}</span>
              <button
                aria-label={t('One more')}
                disabled={l.qtyMilli >= l.maxMilli}
                onClick={() => setQty(l.productId, l.qtyMilli + stepOf(l))}
              >
                +
              </button>
            </div>
            <strong className="num">{lbp(Math.round((l.priceLbp * l.qtyMilli) / 1000))}</strong>
          </li>
        ))}
      </ul>
      <section className="card totals">
        <div>
          <span>{t('Items')}</span>
          <span data-testid="estimate-goods">{lbp(goods)}</span>
        </div>
        {zone && (
          <div>
            <span>{t('Delivery to {area}', { area: zone.name })}</span>
            <span>{lbp(zone.feeLbp)}</span>
          </div>
        )}
        <p className="muted small">
          {t('The shop works out the final total, rounded, when you place the order. You pay in cash on delivery.')}
        </p>
      </section>
      {belowMinimum && zone && (
        <p className="banner warn" role="alert">
          {t('The smallest order for {area} is {min}. Add {more} more.', {
            area: zone.name,
            min: lbp(zone.minOrderLbp),
            more: lbp(zone.minOrderLbp - goods),
          })}
        </p>
      )}
      <div className="row">
        <Link className="btn" to="/">
          {t('Keep shopping')}
        </Link>
        {customer ? (
          <Link
            className={`btn primary ${belowMinimum ? 'disabled' : ''}`}
            aria-disabled={belowMinimum}
            to={belowMinimum ? '#' : '/checkout'}
            data-testid="to-checkout"
          >
            {t('Checkout')}
          </Link>
        ) : (
          <Link className="btn primary" to="/account?next=/checkout" data-testid="to-checkout">
            {t('Sign in to order')}
          </Link>
        )}
      </div>
    </main>
  );
}

/** One key per distinct attempt: pressing the button twice, or retrying after a lost answer, is ONE order; a changed cart is a new one. */
function keyFor(signature: string): string {
  try {
    const raw = window.sessionStorage.getItem('shop.orderKey');
    if (raw) {
      const k = JSON.parse(raw) as { sig: string; key: string };
      if (k.sig === signature) return k.key;
    }
    const key = crypto.randomUUID();
    window.sessionStorage.setItem('shop.orderKey', JSON.stringify({ sig: signature, key }));
    return key;
  } catch {
    return crypto.randomUUID();
  }
}

export function CheckoutPage() {
  const t = useT();
  const nav = useNavigate();
  const { cart, zone, customer } = useStore();
  const [saved, setSaved] = useState<Address[]>([]);
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [save, setSave] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [short, setShort] = useState<Short[]>([]);

  useEffect(() => {
    get<{ data: Address[] }>('/me/addresses')
      .then((r) => {
        setSaved(r.data);
        const first = r.data[0];
        if (first) setAddress((a) => a || first.text);
      })
      .catch(() => setSaved([]));
  }, []);

  if (!customer || !zone || cart.length === 0)
    return (
      <main className="page">
        <p className="muted">{t('Your cart is empty.')}</p>
        <Link className="btn primary" to="/">
          {t('Start shopping')}
        </Link>
      </main>
    );

  async function place() {
    if (!zone) return;
    if (address.trim().length < 3) return setError(t('Type the address we should deliver to.'));
    setBusy(true);
    setError('');
    setShort([]);
    const lines = cart.map((l) => ({ productId: l.productId, qty: qty(l.qtyMilli) }));
    const key = keyFor(JSON.stringify({ zone: zone.id, lines, address: address.trim(), note: note.trim() }));
    try {
      const r = await post<{ order: { id: number } }>(
        '/orders',
        { zoneId: zone.id, address: address.trim(), note: note.trim() || undefined, lines },
        { 'Idempotency-Key': key },
      );
      if (save && !saved.some((a) => a.text === address.trim()))
        await post('/me/addresses', { label: zone.name, zoneId: zone.id, text: address.trim() }).catch(() => undefined);
      try {
        window.sessionStorage.removeItem('shop.orderKey');
      } catch {
        /* nothing to clear */
      }
      clearCart();
      nav(`/orders/${r.order.id}`, { replace: true });
    } catch (e) {
      setError(problemText(e));
      if (e instanceof ApiError && Array.isArray(e.extra.short)) setShort(e.extra.short as Short[]);
    } finally {
      setBusy(false);
    }
  }

  function adjust() {
    for (const s of short) setQty(s.productId, s.availableMilli);
    setShort([]);
    setError('');
  }

  return (
    <main className="page">
      <h1>{t('Checkout')}</h1>
      <section className="card stack">
        <p>
          <strong>{customer.name}</strong> <span className="muted">{customer.phone}</span>
        </p>
        <p className="muted small">{t('Delivery to {area}', { area: zone.name })}</p>
        {saved.length > 0 && (
          <label className="field">
            {t('Saved addresses')}
            <select
              value=""
              onChange={(e) => e.target.value && setAddress(saved.find((a) => String(a.id) === e.target.value)?.text ?? address)}
            >
              <option value="">{t('Choose one')}</option>
              {saved.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.text}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          {t('Address')}
          <textarea rows={3} maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} data-testid="address" />
        </label>
        <label className="field">
          {t('Note for the shop (optional)')}
          <input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> {t('Save this address')}
        </label>
      </section>
      <section className="card totals">
        <div>
          <span>{t('Items')}</span>
          <span>{lbp(estimate(cart))}</span>
        </div>
        <div>
          <span>{t('Delivery')}</span>
          <span>{lbp(zone.feeLbp)}</span>
        </div>
        <p className="muted small">{t('You pay in cash when the order arrives. The shop confirms the final total.')}</p>
      </section>
      {error && (
        <div className="banner warn" role="alert" data-testid="order-error">
          <p>{error}</p>
          {short.length > 0 && (
            <>
              <ul>
                {short.map((s) => (
                  <li key={s.productId}>{t('{name}: only {n} left', { name: s.name, n: qty(s.availableMilli) })}</li>
                ))}
              </ul>
              <button className="btn" onClick={adjust}>
                {t('Adjust my cart')}
              </button>
            </>
          )}
        </div>
      )}
      <button className="btn primary big" disabled={busy} onClick={() => void place()} data-testid="place-order">
        {busy ? t('Placing your order…') : t('Place the order')}
      </button>
    </main>
  );
}
