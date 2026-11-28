import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, get, patch, post } from '../lib/api';
import { money, parseMinorStrict } from '../lib/format';
import { blank, fromProduct, productBody, type Form } from '../lib/productForm';
import { canCatalog, type Me } from '../lib/session';
import type { Lists, ListRow, Product } from './catalogData';
import { useBranches } from './PeoplePage';

const Select = ({
  label,
  value,
  rows,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  rows: ListRow[];
  onChange: (v: string) => void;
  disabled: boolean;
}) => (
  <label className="field">
    {label}
    <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">None</option>
      {rows.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </select>
  </label>
);

/** One product of the chain: its details (the catalog role changes them, everyone else reads) and the price each branch sells it at. */
export function ProductEditor({ id, me, lists, onClose }: { id: number | 'new'; me: Me; lists: Lists; onClose: () => void }) {
  const edit = canCatalog(me);
  const queryClient = useQueryClient();
  const isNew = id === 'new';
  const product = useQuery({ queryKey: ['product', id], queryFn: () => get<Product>(`/products/${id}`), enabled: !isNew });
  const [form, setForm] = useState<Form>(blank());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadedAt, setLoadedAt] = useState('');

  // Fill the form when the product arrives, and again when it changed (after a save), never while a person is typing over it.
  useEffect(() => {
    if (product.data && product.data.updatedAt !== loadedAt) {
      setForm(fromProduct(product.data));
      setLoadedAt(product.data.updatedAt);
    }
  }, [product.data, loadedAt]);

  const set = (patchValues: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patchValues }));
    setNotice('');
    setError('');
  };
  const fail = (e: unknown) => {
    setNotice('');
    setError(e instanceof ApiError ? e.message : 'That could not be saved.');
  };
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['products'] });
    await queryClient.invalidateQueries({ queryKey: ['product', id] });
  };

  const save = useMutation({
    mutationFn: async () => {
      const parsed = productBody(form);
      if (!parsed.ok) throw new ApiError(0, 'VALIDATION', parsed.problem);
      return isNew ? post<Product>('/products', parsed.body) : patch<Product>(`/products/${id}`, parsed.body);
    },
    onSuccess: async (p) => {
      await refresh();
      setError('');
      setNotice(isNew ? `${p.name} was added. Every connected branch receives it.` : 'Saved. Every connected branch receives the change.');
      if (isNew) onClose();
    },
    onError: fail,
  });
  const setActive = useMutation({
    mutationFn: (active: boolean) => patch<Product>(`/products/${id}`, { active }),
    onSuccess: async (p) => {
      await refresh();
      setError('');
      setNotice(p.active ? 'The product is on sale again.' : 'The product is retired. Branches hide it; its history stays.');
    },
    onError: fail,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  const p = product.data;
  return (
    <div className="stack">
      <p>
        <button className="btn" onClick={onClose}>
          &larr; All products
        </button>
      </p>
      <h1>{isNew ? 'New product' : (p?.name ?? 'Product')}</h1>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {notice && <div className="banner ok">{notice}</div>}
      {!isNew && product.isLoading && <p className="muted">Loading&hellip;</p>}
      {!isNew && p && !p.active && <div className="banner warn">This product is retired: branches hide it and nobody can sell it.</div>}

      {(isNew || p) && (
        <form className="card stack" onSubmit={submit} aria-label="Product details">
          <div className="row">
            <label className="field grow">
              Name
              <input value={form.name} onChange={(e) => set({ name: e.target.value })} disabled={!edit} maxLength={200} />
            </label>
            <label className="field">
              Barcode
              <input
                value={form.barcode}
                onChange={(e) => set({ barcode: e.target.value })}
                disabled={!edit}
                inputMode="numeric"
                autoComplete="off"
              />
            </label>
          </div>
          <div className="row">
            <label className="field">
              Currency
              <select value={form.currency} onChange={(e) => set({ currency: e.target.value === 'LBP' ? 'LBP' : 'USD' })} disabled={!edit}>
                <option value="USD">USD</option>
                <option value="LBP">LBP</option>
              </select>
            </label>
            <label className="field">
              Selling price ({form.currency}, tax included)
              <input
                value={form.price}
                onChange={(e) => set({ price: e.target.value })}
                disabled={!edit}
                inputMode="decimal"
                autoComplete="off"
              />
            </label>
            <label className="field">
              Cost ({form.currency})
              <input
                value={form.cost}
                onChange={(e) => set({ cost: e.target.value })}
                disabled={!edit}
                inputMode="decimal"
                autoComplete="off"
              />
            </label>
          </div>
          <div className="row">
            <Select
              label="Category"
              value={form.categoryId}
              rows={lists.categories}
              onChange={(v) => set({ categoryId: v })}
              disabled={!edit}
            />
            <Select label="Brand" value={form.brandId} rows={lists.brands} onChange={(v) => set({ brandId: v })} disabled={!edit} />
            <Select label="Unit" value={form.unitId} rows={lists.units} onChange={(v) => set({ unitId: v })} disabled={!edit} />
            <Select
              label="Supplier"
              value={form.supplierId}
              rows={lists.suppliers}
              onChange={(v) => set({ supplierId: v })}
              disabled={!edit}
            />
          </div>
          <div className="row">
            <label className="field">
              Stock alert
              <input
                value={form.alert}
                onChange={(e) => set({ alert: e.target.value })}
                disabled={!edit}
                inputMode="decimal"
                autoComplete="off"
              />
              <span className="muted small">Tell the owner when stock falls to this. Empty means never.</span>
            </label>
            <label className="field">
              Expiry date
              <input type="date" value={form.expiry} onChange={(e) => set({ expiry: e.target.value })} disabled={!edit} />
            </label>
            <label className="field grow">
              Name on the receipt
              <input value={form.receiptName} onChange={(e) => set({ receiptName: e.target.value })} disabled={!edit} maxLength={200} />
              <span className="muted small">
                Plain English letters only. Empty: made from the name (Arabic is written in Latin letters).
              </span>
            </label>
          </div>
          {edit && (
            <div className="row">
              <button className="btn primary" type="submit" disabled={save.isPending}>
                {isNew ? 'Add the product' : 'Save changes'}
              </button>
              {!isNew && p && (
                <button type="button" className="btn" disabled={setActive.isPending} onClick={() => setActive.mutate(!p.active)}>
                  {p.active ? 'Retire the product' : 'Put it on sale again'}
                </button>
              )}
            </div>
          )}
          {!edit && <p className="muted small">Your role can read the catalog but not change it.</p>}
        </form>
      )}

      {!isNew && p && <BranchPrices product={p} edit={edit} />}
    </div>
  );
}

/** The price each branch sells this product at: its own price if HQ set one, otherwise the product's price. In the product's own currency. */
function BranchPrices({ product, edit }: { product: Product; edit: boolean }) {
  const queryClient = useQueryClient();
  const branches = useBranches();
  const prices = useQuery({
    queryKey: ['product-prices', product.id],
    queryFn: () => get<{ data: { branchId: number; priceMinor: number }[] }>(`/products/${product.id}/prices`).then((r) => r.data),
  });
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const own = new Map((prices.data ?? []).map((x) => [x.branchId, x.priceMinor]));
  const shops = (branches.data ?? []).filter((b) => b.active && b.kind === 'sale');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['product-prices', product.id] });
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : 'That could not be saved.');

  const setPrice = useMutation({
    mutationFn: ({ branchId, priceMinor }: { branchId: number; priceMinor: number }) =>
      api('PUT', `/branches/${branchId}/prices/${product.id}`, { priceMinor }),
    onSuccess: async (_r, v) => {
      setError('');
      setTyped((t) => ({ ...t, [v.branchId]: '' }));
      await refresh();
    },
    onError: fail,
  });
  const removePrice = useMutation({
    mutationFn: (branchId: number) => api('DELETE', `/branches/${branchId}/prices/${product.id}`),
    onSuccess: async () => {
      setError('');
      await refresh();
    },
    onError: fail,
  });

  function set(branchId: number) {
    const priceMinor = parseMinorStrict(typed[branchId] ?? '', product.currency);
    if (priceMinor === null) {
      setError(product.currency === 'USD' ? 'A branch price is an amount like 5.50.' : 'A branch price is a whole number of lira.');
      return;
    }
    setPrice.mutate({ branchId, priceMinor });
  }

  return (
    <section className="card stack" aria-label="Branch prices">
      <h2>Price at each shop</h2>
      <p className="muted small">
        A shop sells at the product&rsquo;s price ({money(product.priceMinor, product.currency)}) unless HQ sets its own price here. Prices
        are in {product.currency}.
      </p>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {shops.length === 0 ? (
        <p className="muted">No shop is connected yet.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Shop</th>
                <th className="num">Sells at</th>
                {edit && <th>Its own price</th>}
              </tr>
            </thead>
            <tbody>
              {shops.map((b) => {
                const mine = own.get(b.id);
                return (
                  <tr key={b.id} data-testid="branch-price-row">
                    <td>{b.name}</td>
                    <td className="num">
                      {money(mine ?? product.priceMinor, product.currency)}
                      {mine === undefined ? (
                        <span className="muted small"> (product price)</span>
                      ) : (
                        <span className="pill ok"> own price</span>
                      )}
                    </td>
                    {edit && (
                      <td>
                        <div className="row">
                          <input
                            value={typed[b.id] ?? ''}
                            onChange={(e) => setTyped((t) => ({ ...t, [b.id]: e.target.value }))}
                            inputMode="decimal"
                            autoComplete="off"
                            aria-label={`Own price at ${b.name}`}
                          />
                          <button className="btn" onClick={() => set(b.id)} disabled={setPrice.isPending}>
                            Set price
                          </button>
                          {mine !== undefined && (
                            <button
                              className="btn"
                              onClick={() => removePrice.mutate(b.id)}
                              disabled={removePrice.isPending}
                              aria-label={`Use the product price at ${b.name}`}
                            >
                              Use the product price
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
