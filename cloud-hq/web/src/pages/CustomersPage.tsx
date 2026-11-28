import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import { lbp, phoneText } from '../lib/format';
import { useT } from '../lib/lang';

type Customer = {
  phoneKey: string;
  name: string;
  totalBalanceLbp: number;
  unplacedLbp: number;
  branches: { branchId: number; branch: string; customerId: number; name: string; balanceLbp: number }[];
};
type Answer = { data: Customer[]; withoutPhone: number };

/**
 * The chain's customers (docs/15 §7). A person is recognised across shops by their phone number, however it is written, and what they owe is added
 * up. HQ only reads here: customers are made and changed at their shop, and a debt is paid at a shop.
 */
export function CustomersPage() {
  const t = useT();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [owing, setOwing] = useState(false);
  const [limit, setLimit] = useState('50');

  useEffect(() => {
    const t = window.setTimeout(() => setQ(typed.trim()), 300);
    return () => window.clearTimeout(t);
  }, [typed]);

  const query = new URLSearchParams({ owing: String(owing), limit });
  if (q) query.set('q', q);
  const list = useQuery({ queryKey: ['customers', query.toString()], queryFn: () => get<Answer>(`/customers?${query.toString()}`) });
  const rows = list.data?.data ?? [];
  const withoutPhone = list.data?.withoutPhone ?? 0;
  const owed = rows.reduce((sum, c) => sum + c.totalBalanceLbp, 0);

  return (
    <div className="stack">
      <h1>{t('Customers')}</h1>
      <p className="muted">
        {t(
          'One person is one phone number, even at several shops. What they owe is added up across the shops. HQ only reads this page: customers are made and changed at their shop.',
        )}
      </p>
      <section className="card stack">
        <div className="row">
          <label className="field grow">
            {t('Find a customer (name or phone number)')}
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </label>
          <label className="field">
            {t('Show at most')}
            <select value={limit} onChange={(e) => setLimit(e.target.value)}>
              <option value="50">50</option>
              <option value="100">100</option>
              <option value="200">200</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={owing} onChange={(e) => setOwing(e.target.checked)} /> {t('Only people who owe money')}
          </label>
        </div>
        {withoutPhone > 0 && (
          <div className="banner warn" data-testid="without-phone">
            {withoutPhone === 1
              ? t(
                  '1 customer has no phone number at their shop, so HQ cannot tell whether they are the same person as someone at another shop. They are not listed here.',
                )
              : t(
                  '{n} customers have no phone number at their shop, so HQ cannot tell whether they are the same person as someone at another shop. They are not listed here.',
                  { n: withoutPhone },
                )}
          </div>
        )}
        {list.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : list.isError ? (
          <div className="banner warn" role="alert">
            {t('The customers could not be read.')}
          </div>
        ) : rows.length === 0 ? (
          <p className="muted">{q || owing ? t('No customer matches.') : t('No customer has a phone number yet.')}</p>
        ) : (
          <>
            <p className="muted small" data-testid="customers-total">
              {rows.length === 1
                ? t('1 person, owing {amount} in all.', { amount: lbp(owed) })
                : t('{n} people, owing {amount} in all.', { n: rows.length, amount: lbp(owed) })}
            </p>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>{t('Customer')}</th>
                    <th>{t('Phone')}</th>
                    <th>{t('Owes at each shop')}</th>
                    <th className="num">{t('Owes in all')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.phoneKey} data-testid="customer-row">
                      <td>
                        <strong>{c.name}</strong>
                        {c.branches.length > 1 && <span className="pill"> {t('{n} shops', { n: c.branches.length })}</span>}
                      </td>
                      <td>
                        <code>{phoneText(c.phoneKey)}</code>
                      </td>
                      <td>
                        {c.branches.map((b) => (
                          <div key={`${b.branchId}-${b.customerId}`}>
                            {b.branch}: {lbp(b.balanceLbp)}
                            {b.name !== c.name && <span className="muted small"> {t('(written as {name})', { name: b.name })}</span>}
                          </div>
                        ))}
                        {c.unplacedLbp > 0 && (
                          <div className="muted small">
                            {t('{amount} was paid at one shop for a debt at another and is not placed on a sale yet.', {
                              amount: lbp(c.unplacedLbp),
                            })}
                          </div>
                        )}
                      </td>
                      <td className="num">
                        <strong>{lbp(c.totalBalanceLbp)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
