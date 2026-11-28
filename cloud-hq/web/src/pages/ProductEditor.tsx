import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, get, patch, post } from '../lib/api';
import { money, parseMinorStrict } from '../lib/format';
import { blank, fromProduct, productBody, type Form } from '../lib/productForm';
import { canCatalog, type Me } from '../lib/session';
import type { Lists, ListRow, Product } from './catalogData';
import { useBranches } from './PeoplePage';
import { useT } from '../lib/lang';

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
}) => {
  const t = useT();
  return (
    <label className="field">
      {t(label)}
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">{t('None')}</option>
        {rows.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
    </label>
  );
};

/** One product of the chain: its details (the catalog role changes them, everyone else reads) and the price each branch sells it at. */
export function ProductEditor({ id, me, lists, onClose }: { id: number | 'new'; me: Me; lists: Lists; onClose: () => void }) {
  const t = useT();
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
    setError(e instanceof ApiError ? e.message : t('That could not be saved.'));
  };
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['products'] });
    await queryClient.invalidateQueries({ queryKey: ['product', id] });
  };

  const save = useMutation({
    mutationFn: async () => {
      const parsed = productBody(form);
      if (!parsed.ok) throw new ApiError(0, 'VALIDATION', t(parsed.problem));
      return isNew ? post<Product>('/products', parsed.body) : patch<Product>(`/products/${id}`, parsed.body);
    },
    onSuccess: async (p) => {
      await refresh();
      setError('');
      setNotice(
        isNew
          ? t('{name} was added. Every connected branch receives it.', { name: p.name })
          : t('Saved. Every connected branch receives the change.'),
      );
      if (isNew) onClose();
    },
    onError: fail,
  });
  const setActive = useMutation({
    mutationFn: (active: boolean) => patch<Product>(`/products/${id}`, { active }),
    onSuccess: async (p) => {
      await refresh();
      setError('');
      setNotice(p.active ? t('The product is on sale again.') : t('The product is retired. Branches hide it; its history stays.'));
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
          {t('← All products')}
        </button>
      </p>
      <h1>{isNew ? t('New product') : (p?.name ?? t('Product'))}</h1>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {notice && <div className="banner ok">{notice}</div>}
      {!isNew && product.isLoading && <p className="muted">{t('Loading…')}</p>}
      {!isNew && p && !p.active && (
        <div className="banner warn">{t('This product is retired: branches hide it and nobody can sell it.')}</div>
      )}

      {(isNew || p) && (
        <form className="card stack" onSubmit={submit} aria-label={t('Product details')}>
          <div className="row">
            <label className="field grow">
              {t('Name')}
              <input value={form.name} onChange={(e) => set({ name: e.target.value })} disabled={!edit} maxLength={200} />
            </label>
            <label className="field">
              {t('Barcode')}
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
              {t('Currency')}
              <select value={form.currency} onChange={(e) => set({ currency: e.target.value === 'LBP' ? 'LBP' : 'USD' })} disabled={!edit}>
                <option value="USD">USD</option>
                <option value="LBP">LBP</option>
              </select>
            </label>
            <label className="field">
              {t('Selling price ({currency}, tax included)', { currency: form.currency })}
              <input
                value={form.price}
                onChange={(e) => set({ price: e.target.value })}
                disabled={!edit}
                inputMode="decimal"
                autoComplete="off"
              />
            </label>
            <label className="field">
              {t('Cost ({currency})', { currency: form.currency })}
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
              {t('Stock alert')}
              <input
                value={form.alert}
                onChange={(e) => set({ alert: e.target.value })}
                disabled={!edit}
                inputMode="decimal"
                autoComplete="off"
              />
              <span className="muted small">{t('Tell the owner when stock falls to this. Empty means never.')}</span>
            </label>
            <label className="field">
              {t('Expiry date')}
              <input type="date" value={form.expiry} onChange={(e) => set({ expiry: e.target.value })} disabled={!edit} />
            </label>
            <label className="field grow">
              {t('Name on the receipt')}
              <input value={form.receiptName} onChange={(e) => set({ receiptName: e.target.value })} disabled={!edit} maxLength={200} />
              <span className="muted small">
                {t('Plain English letters only. Empty: made from the name (Arabic is written in Latin letters).')}
              </span>
            </label>
          </div>
          {edit && (
            <div className="row">
              <button className="btn primary" type="submit" disabled={save.isPending}>
                {isNew ? t('Add the product') : t('Save changes')}
              </button>
              {!isNew && p && (
                <button type="button" className="btn" disabled={setActive.isPending} onClick={() => setActive.mutate(!p.active)}>
                  {p.active ? t('Retire the product') : t('Put it on sale again')}
                </button>
              )}
            </div>
          )}
          {!edit && <p className="muted small">{t('Your role can read the catalog but not change it.')}</p>}
        </form>
      )}

      {!isNew && p && <BranchPrices product={p} edit={edit} />}
    </div>
  );
}

/** The price each branch sells this product at: its own price if HQ set one, otherwise the product's price. In the product's own currency. */
function BranchPrices({ product, edit }: { product: Product; edit: boolean }) {
  const t = useT();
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
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : t('That could not be saved.'));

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
      setError(product.currency === 'USD' ? t('A branch price is an amount like 5.50.') : t('A branch price is a whole number of lira.'));
      return;
    }
    setPrice.mutate({ branchId, priceMinor });
  }

  return (
    <section className="card stack" aria-label={t('Branch prices')}>
      <h2>{t('Price at each shop')}</h2>
      <p className="muted small">
        {t('A shop sells at the product’s price ({price}) unless HQ sets its own price here. Prices are in {currency}.', {
          price: money(product.priceMinor, product.currency),
          currency: product.currency,
        })}
      </p>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {shops.length === 0 ? (
        <p className="muted">{t('No shop is connected yet.')}</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>{t('Shop')}</th>
                <th className="num">{t('Sells at')}</th>
                {edit && <th>{t('Its own price')}</th>}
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
                        <span className="muted small"> {t('(product price)')}</span>
                      ) : (
                        <span className="pill ok"> {t('own price')}</span>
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
                            aria-label={t('Own price at {name}', { name: b.name })}
                          />
                          <button className="btn" onClick={() => set(b.id)} disabled={setPrice.isPending}>
                            {t('Set price')}
                          </button>
                          {mine !== undefined && (
                            <button
                              className="btn"
                              onClick={() => removePrice.mutate(b.id)}
                              disabled={removePrice.isPending}
                              aria-label={t('Use the product price at {name}', { name: b.name })}
                            >
                              {t('Use the product price')}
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
