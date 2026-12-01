import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get, problemText } from '../lib/api';
import { lbp, qty } from '../lib/format';
import { useT } from '../lib/i18n';
import { addToCart, setQty, setZone, stepOf, useStore, type Zone } from '../lib/store';

type ZoneRow = Zone & { open: boolean };
type Meta = { stale: boolean };
type Product = {
  id: number;
  name: string;
  priceLbp: number | null;
  unit: string | null;
  fractional: boolean;
  image: string | null;
  availableMilli: number;
};
const PAGE = 30;
const BASE = import.meta.env.BASE_URL;

/** Choose where to deliver: the area decides which shop serves the order, what is in stock, the fee and the smallest order. */
export function AreaPage() {
  const t = useT();
  const nav = useNavigate();
  const [zones, setZones] = useState<ZoneRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    get<{ data: ZoneRow[] }>('/zones')
      .then((r) => setZones(r.data))
      .catch((e) => setError(problemText(e)));
  }, []);
  return (
    <main className="page">
      <h1>{t('Where should we deliver?')}</h1>
      {error && (
        <p className="banner warn" role="alert">
          {error}
        </p>
      )}
      {zones === null && !error && <p className="muted">{t('Loading…')}</p>}
      {zones?.length === 0 && <p className="muted">{t('The shop is not taking orders yet. Please come back soon.')}</p>}
      <ul className="list">
        {zones?.map((z) => (
          <li key={z.id}>
            <button
              className="card choice"
              data-testid="zone-choice"
              disabled={!z.open}
              onClick={() => {
                setZone({ id: z.id, name: z.name, feeLbp: z.feeLbp, minOrderLbp: z.minOrderLbp });
                nav('/');
              }}
            >
              <strong>{z.name}</strong>
              <span className="muted small">
                {z.open
                  ? t('Delivery {fee} · smallest order {min}', { fee: lbp(z.feeLbp), min: lbp(z.minOrderLbp) })
                  : t('Not taking orders right now')}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}

export function ShopPage() {
  const t = useT();
  const { zone, cart } = useStore();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<number | null>(null);
  const [categories, setCategories] = useState<{ id: number; name: string; count: number }[]>([]);
  const [items, setItems] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const zoneId = zone?.id;

  // what the search box says, a moment after the customer stops typing
  useEffect(() => {
    const h = setTimeout(() => setQuery(text.trim()), 300);
    return () => clearTimeout(h);
  }, [text]);

  useEffect(() => {
    if (!zoneId) return;
    get<{ data: { id: number; name: string; count: number }[] }>(`/categories?zone=${zoneId}`)
      .then((r) => setCategories(r.data))
      .catch(() => setCategories([]));
  }, [zoneId]);

  async function load(offset: number) {
    if (!zoneId) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({ zone: String(zoneId), offset: String(offset), limit: String(PAGE) });
      if (query) params.set('q', query);
      if (category) params.set('category', String(category));
      const r = await get<{ data: Product[]; total: number; meta: Meta }>(`/catalog?${params}`);
      setItems((old) => (offset === 0 ? r.data : [...old, ...r.data]));
      setTotal(r.total);
      setStale(r.meta.stale);
      setError('');
    } catch (e) {
      setError(problemText(e));
      // an area the shop no longer has: choose again
      if ((e as { code?: string }).code === 'ZONE_UNKNOWN') setZone(null);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load(0);
  }, [zoneId, query, category]);

  if (!zone) return <AreaPage />;
  const inCart = (id: number) => cart.find((l) => l.productId === id);

  return (
    <main className="page">
      <input
        className="search"
        type="search"
        placeholder={t('Search for a product')}
        aria-label={t('Search for a product')}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {categories.length > 0 && (
        <div className="chips" role="tablist" aria-label={t('Categories')}>
          <button className={`chip ${category === null ? 'on' : ''}`} onClick={() => setCategory(null)}>
            {t('All')}
          </button>
          {categories.map((c) => (
            <button key={c.id} className={`chip ${category === c.id ? 'on' : ''}`} onClick={() => setCategory(c.id)}>
              {c.name}
            </button>
          ))}
        </div>
      )}
      {stale && <p className="banner warn">{t('Prices and availability may be a little out of date.')}</p>}
      {error && (
        <p className="banner warn" role="alert">
          {error}
        </p>
      )}
      {!loading && !error && items.length === 0 && <p className="muted">{t('Nothing found.')}</p>}
      <ul className="grid">
        {items.map((p) => {
          const line = inCart(p.id);
          return (
            <li key={p.id} className="card product" data-testid="product-card">
              <div className="pic">
                {p.image ? (
                  <img src={`${BASE}api/v1/pictures/${p.image}`} alt="" loading="lazy" />
                ) : (
                  <span className="noimg" aria-hidden="true" />
                )}
              </div>
              <strong className="pname">{p.name}</strong>
              <span className="muted small">
                {p.priceLbp === null ? '' : lbp(p.priceLbp)}
                {p.unit ? ` / ${p.unit}` : ''}
              </span>
              {line ? (
                <div className="stepper">
                  <button aria-label={t('One less')} onClick={() => setQty(p.id, line.qtyMilli - stepOf(p))}>
                    −
                  </button>
                  <span data-testid="line-qty">{qty(line.qtyMilli)}</span>
                  <button
                    aria-label={t('One more')}
                    disabled={line.qtyMilli >= p.availableMilli}
                    onClick={() => setQty(p.id, line.qtyMilli + stepOf(p), p.availableMilli)}
                  >
                    +
                  </button>
                </div>
              ) : (
                <button
                  className="btn primary"
                  data-testid="add-to-cart"
                  onClick={() =>
                    addToCart({
                      productId: p.id,
                      name: p.name,
                      priceLbp: p.priceLbp ?? 0,
                      unit: p.unit,
                      fractional: p.fractional,
                      maxMilli: p.availableMilli,
                      image: p.image,
                    })
                  }
                >
                  {t('Add')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {items.length < total && (
        <button className="btn" disabled={loading} onClick={() => void load(items.length)}>
          {t('Show more')}
        </button>
      )}
      {cart.length > 0 && (
        <Link className="cartbar" to="/cart" data-testid="cart-bar">
          {t('View cart ({n})', { n: cart.length })}
        </Link>
      )}
    </main>
  );
}
