import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { get } from '../lib/api';
import { money, qtyText } from '../lib/format';
import { canCatalog, type Me } from '../lib/session';
import { CatalogImport } from './CatalogImport';
import { CatalogLists } from './CatalogLists';
import { nameIn, useLists, type Product } from './catalogData';
import { ProductEditor } from './ProductEditor';

const TABS = ['Products', 'Lists', 'Import'] as const;
type Tab = (typeof TABS)[number];

/** The chain's catalog (docs/12 §15 to §20): HQ owns the products and their lists, every connected branch receives them. */
export function CatalogPage({ me }: { me: Me }) {
  const [params, setParams] = useSearchParams();
  const lists = useLists();
  const tab: Tab = TABS.find((t) => t === params.get('tab')) ?? 'Products';
  const productParam = params.get('product');
  const openId = productParam === 'new' ? 'new' : productParam && /^\d+$/.test(productParam) ? Number(productParam) : null;
  const go = (next: Record<string, string>) => setParams(next);

  if (openId !== null) return <ProductEditor id={openId} me={me} lists={lists} onClose={() => go({})} />;

  return (
    <div className="stack">
      <h1>Catalog</h1>
      <div className="tabs" role="tablist" aria-label="Catalog">
        {TABS.filter((t) => t !== 'Import' || canCatalog(me)).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={tab === t ? 'tab on' : 'tab'}
            onClick={() => go(t === 'Products' ? {} : { tab: t })}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === 'Products' && (
        <Products me={me} lists={lists} open={(id) => go({ product: String(id) })} add={() => go({ product: 'new' })} />
      )}
      {tab === 'Lists' && <CatalogLists me={me} />}
      {tab === 'Import' && canCatalog(me) && <CatalogImport />}
    </div>
  );
}

function Products({ me, lists, open, add }: { me: Me; lists: ReturnType<typeof useLists>; open: (id: number) => void; add: () => void }) {
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [active, setActive] = useState<'true' | 'false' | 'all'>('true');

  // Search as the person types, but ask HQ only when they pause.
  useEffect(() => {
    const t = window.setTimeout(() => setQ(typed.trim()), 300);
    return () => window.clearTimeout(t);
  }, [typed]);

  const query = new URLSearchParams({ active, limit: '50' });
  if (q) query.set('q', q);
  if (categoryId) query.set('categoryId', categoryId);
  if (brandId) query.set('brandId', brandId);
  if (supplierId) query.set('supplierId', supplierId);
  const list = useInfiniteQuery({
    queryKey: ['products', query.toString()],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => {
      const u = new URLSearchParams(query);
      if (pageParam) u.set('cursor', String(pageParam));
      return get<{ data: Product[]; nextCursor: number | null }>(`/products?${u.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = (list.data?.pages ?? []).flatMap((p) => p.data);

  return (
    <section className="card stack">
      <div className="row">
        <label className="field grow">
          Find a product (name or barcode)
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          Category
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">All</option>
            {lists.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Brand
          <select value={brandId} onChange={(e) => setBrandId(e.target.value)}>
            <option value="">All</option>
            {lists.brands.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Supplier
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">All</option>
            {lists.suppliers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Show
          <select
            value={active}
            onChange={(e) => setActive(e.target.value === 'false' ? 'false' : e.target.value === 'all' ? 'all' : 'true')}
          >
            <option value="true">On sale</option>
            <option value="false">Retired</option>
            <option value="all">Both</option>
          </select>
        </label>
      </div>
      {canCatalog(me) && (
        <p>
          <button className="btn primary" onClick={add}>
            New product
          </button>
        </p>
      )}
      {list.isLoading ? (
        <p className="muted">Loading&hellip;</p>
      ) : rows.length === 0 ? (
        <p className="muted">
          {q || categoryId || brandId || supplierId ? 'No product matches.' : 'The catalog is empty. Add a product or import a file.'}
        </p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Barcode</th>
                <th className="num">Price</th>
                <th className="num">Cost</th>
                <th>Category</th>
                <th>Brand</th>
                <th className="num">Alert</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className={p.active ? '' : 'off'} data-testid="product-row">
                  <td>
                    <strong>{p.name}</strong>
                    {!p.active && <span className="pill bad"> retired</span>}
                  </td>
                  <td>
                    <code>{p.barcode}</code>
                  </td>
                  <td className="num">{money(p.priceMinor, p.currency)}</td>
                  <td className="num">{money(p.costMinor, p.currency)}</td>
                  <td>{nameIn(lists.categories, p.categoryId)}</td>
                  <td>{nameIn(lists.brands, p.brandId)}</td>
                  <td className="num">{p.stockAlert === null ? '' : qtyText(Math.round(p.stockAlert * 1000))}</td>
                  <td>
                    <button className="btn" onClick={() => open(p.id)} aria-label={`Open ${p.name}`}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.hasNextPage && (
        <p>
          <button className="btn" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
            Show more
          </button>
        </p>
      )}
    </section>
  );
}
