import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { ApiError, get } from '../../lib/api';
import { fmtLbp, fmtMoney } from '../../lib/money';
import { ALERT_TEXT, clockTime, type TillDetail, type TillEvent } from '../../lib/tills';
import type { Currency } from '../../lib/types';
import { useT } from '../../store/lang';
import { StateChip, useOpenFor } from './TillsPage';
import { useAgo } from './useAgo';

const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;
const methodName: Record<string, string> = { cash: 'Cash', whish: 'Whish', omt: 'OMT' };

/** One line of the feed: what happened at the till, in words, and the amount. */
function useEventLine(): (e: TillEvent) => { text: string; amount: string | null; tone: '' | 'muted' | 'danger' } {
  const t = useT();
  return (e) => {
    const money = (n: number | undefined, c?: string) => (n === undefined ? null : fmtMoney(n, (c === 'USD' ? 'USD' : 'LBP') as Currency));
    switch (e.kind) {
      case 'sale': {
        const items = t('{n} items', { n: e.items ?? 0 });
        const base = e.customer
          ? t('Sale #{ref} to {name}, {items}', { ref: e.ref ?? 0, name: e.customer, items })
          : t('Sale #{ref}, {items}', { ref: e.ref ?? 0, items });
        const onAccount = (e.restLbp ?? 0) > 0 ? ` · ${t('{amount} on account', { amount: fmtLbp(e.restLbp ?? 0) })}` : '';
        return {
          text: `${e.voided ? `${t('Cancelled')}: ` : ''}${base}${onAccount}`,
          amount: money(e.totalLbp),
          tone: e.voided ? 'muted' : '',
        };
      }
      case 'return':
        return { text: t('Return #{ref} of sale #{sale}', { ref: e.ref ?? 0, sale: e.saleRef ?? 0 }), amount: money(e.valueLbp), tone: '' };
      case 'customerPayment':
        return { text: t('{name} paid on account', { name: e.customer ?? '–' }), amount: money(e.amount, e.currency), tone: '' };
      case 'cashMovement':
        return {
          text:
            e.type === 'in'
              ? t('Cash in: {reason}', { reason: e.reason ?? '' })
              : e.type === 'out'
                ? t('Cash out: {reason}', { reason: e.reason ?? '' })
                : t('Moved between balances: {reason}', { reason: e.reason ?? '' }),
          amount: money(e.amount, e.currency),
          tone: '',
        };
      case 'expense':
        return { text: t('Expense: {title}', { title: e.title ?? '' }), amount: money(e.amount, e.currency), tone: '' };
      case 'registerOpened':
        return { text: t('Register opened'), amount: null, tone: '' };
      case 'registerClosed':
        return { text: t('Register closed'), amount: null, tone: '' };
      case 'printFailed':
        return { text: `${t('A receipt did not print')}${e.error ? `: ${e.error}` : ''}`, amount: null, tone: 'danger' };
    }
  };
}

/**
 * One till, live (docs/21-till-and-branch-activity.md §3): whether it is answering, whose register it is, what it has taken today, the register's expected balances, the hours of
 * the day, and the latest things that happened at it, newest first. It refreshes every three seconds.
 */
export function TillPage() {
  const t = useT();
  const ago = useAgo();
  const openFor = useOpenFor();
  const line = useEventLine();
  const { id } = useParams();
  const q = useQuery({
    queryKey: ['till-activity', id],
    queryFn: () => get<TillDetail>(`/terminals/${id}/activity?limit=50`),
    refetchInterval: 3000,
    retry: false,
  });
  if (q.error instanceof ApiError && q.error.status === 404)
    return (
      <main className="page">
        <p className="muted">{t('There is no such till.')}</p>
        <Link to="/tills">{t('Back to the tills')}</Link>
      </main>
    );
  const d = q.data;
  if (!d) return <main className="page muted">{q.isError ? t('The till could not be loaded.') : t('Loading…')}</main>;
  const x = d.till;
  const busy = d.hourly.filter((h) => h.sales > 0).map((h) => h.hour);
  const first = Math.max(0, Math.min(8, ...busy.map((h) => h - 1)));
  const last = Math.min(23, Math.max(20, ...busy.map((h) => h + 1)));
  const hours = d.hourly.slice(first, last + 1);
  const peak = Math.max(1, ...hours.map((h) => h.totalLbp));

  return (
    <main className="page">
      <p>
        <Link to="/tills">← {t('All tills')}</Link>
      </p>
      <h1 className="row" style={{ gap: 12 }}>
        <Icon name="till" size={26} />
        {x.name}
        <StateChip state={x.state} />
        <span className="live-mark muted small" data-testid="till-live" title={t('Refreshes every few seconds')}>
          <span className="live-dot" aria-hidden="true" /> {t('Live')}
        </span>
      </h1>
      <p className="muted">
        {x.state === 'online' ? t('Answering now.') : t('Last answered {ago}.', { ago: ago(x.lastHeardAt) })}{' '}
        {x.register
          ? t('Register open for {time}, opened by {name}.', { time: openFor(x.register.openMinutes), name: x.register.openedBy ?? '–' })
          : t('Register closed.')}
      </p>

      {x.alerts.length > 0 && (
        <div className="banner warn" role="status" data-testid="till-alerts">
          <ul style={{ margin: 0, paddingInlineStart: 20 }}>
            {x.alerts.map((a) => (
              <li key={a}>{t(ALERT_TEXT[a])}</li>
            ))}
          </ul>
          {x.printing.lastError && x.alerts.includes('PRINT_FAILING') && <div className="small">{x.printing.lastError}</div>}
        </div>
      )}

      <div className="stats">
        <div className="card stat">
          <div className="muted">{t('Taken today')}</div>
          <div className="big-number num" data-testid="till-total">
            {fmtLbp(x.today.totalLbp)}
          </div>
          <div className="muted">{t('{n} sales, average {avg}', { n: x.today.sales, avg: fmtLbp(x.today.averageBasketLbp) })}</div>
        </div>
        <div className="card stat">
          <div className="muted">{t('Last sale')}</div>
          <div className="big-number num">{x.today.lastSaleAt ? clockTime(x.today.lastSaleAt) : '–'}</div>
          <div className="muted">
            {x.today.lastSaleAt
              ? t('{ago} by {name}', { ago: ago(x.today.lastSaleAt), name: x.today.lastSaleBy ?? '–' })
              : t('No sale yet today')}
          </div>
        </div>
        <div className="card stat">
          <div className="muted">{t('Returns and cancelled sales')}</div>
          <div className="big-number num">{x.today.returns + x.today.voids}</div>
          <div className="muted">
            {t('{r} returns ({value}), {v} cancelled', { r: x.today.returns, value: fmtLbp(x.today.returnedLbp), v: x.today.voids })}
          </div>
        </div>
        <div className="card stat">
          <div className="muted">{t('Paid on account today')}</div>
          <div className="big-number num">{x.today.customerPayments}</div>
          <div className="muted num">{fmtLbp(x.today.customerPaymentsLbp)}</div>
        </div>
      </div>

      {x.register && (
        <>
          <h2>{t('In the register now')}</h2>
          <div className="card" data-testid="till-balances">
            {d.balances.length === 0 ? (
              <span className="muted">–</span>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>{t('Money')}</th>
                    <th className="num">{t('Opened with')}</th>
                    <th className="num">{t('Should be there now')}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.balances.map((b) => (
                    <tr key={`${b.method}/${b.currency}`}>
                      <td>{`${t(methodName[b.method] ?? b.method)} ${b.currency}`}</td>
                      <td className="num">{fmtMoney(b.opening, b.currency as Currency)}</td>
                      <td className="num">
                        <strong>{fmtMoney(b.expected, b.currency as Currency)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      <h2>{t('By the hour')}</h2>
      <div className="card bars" role="img" aria-label={t('Takings for each hour of the day')}>
        {hours.map((h) => (
          <div
            key={h.hour}
            className="bar-col"
            title={t('{hour}: {amount} in {n} sales', { hour: hourLabel(h.hour), amount: fmtLbp(h.totalLbp), n: h.sales })}
          >
            <div className="bar" style={{ height: `${Math.round((h.totalLbp / peak) * 100)}%` }} />
            <div className="bar-label">{String(h.hour).padStart(2, '0')}</div>
          </div>
        ))}
      </div>

      <h2>{t('What is happening')}</h2>
      {d.events.length === 0 ? (
        <div className="card empty">{t('Nothing has happened at this till yet.')}</div>
      ) : (
        <ul className="feed card" data-testid="till-feed">
          {d.events.map((e) => {
            const l = line(e);
            return (
              <li key={`${e.kind}-${e.id}`} className={`feed-row${l.tone ? ` ${l.tone}` : ''}`} data-kind={e.kind}>
                <span className="feed-time num">{clockTime(e.at)}</span>
                <span className="feed-text">
                  {l.text}
                  {e.user ? <span className="muted"> · {e.user}</span> : null}
                </span>
                <span className="feed-amount num">{l.amount}</span>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
