import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { get } from '../../lib/api';
import { fmtLbp } from '../../lib/money';
import { ALERT_TEXT, clockTime, openFor, orderTills, STATE_INFO, type TillActivity, type TillsSummary } from '../../lib/tills';
import { useT } from '../../store/lang';
import { useAgo } from './useAgo';

/** The state of a till as a chip: the word and the colour, never the colour alone. */
export function StateChip({ state }: { state: TillActivity['state'] }) {
  const t = useT();
  const info = STATE_INFO[state];
  return (
    <span className={`chip ${info.tone}`} data-testid="till-state" data-state={state}>
      <span className="state-dot" aria-hidden="true" />
      {t(info.label)}
    </span>
  );
}

/** How long a register has been open, in words. */
export function useOpenFor(): (minutes: number) => string {
  const t = useT();
  return (minutes) => {
    const o = openFor(minutes);
    return o.h > 0 ? t('{h} h {min} min', o) : t('{min} min', o);
  };
}

/**
 * Every till of this branch at a glance (docs/21-till-and-branch-activity.md): is it alive, whose register is open, what it has sold today, and what needs a look. The tills that need a
 * look come first. Click one to watch it live. It refreshes itself every few seconds.
 */
export function TillsPage() {
  const t = useT();
  const ago = useAgo();
  const openFor = useOpenFor();
  const q = useQuery({
    queryKey: ['tills-activity'],
    queryFn: () => get<{ generatedAt: string; summary: TillsSummary; data: TillActivity[] }>('/terminals/activity'),
    refetchInterval: 5000,
  });
  const d = q.data;
  if (!d) return <main className="page muted">{q.isError ? t('The tills could not be loaded.') : t('Loading…')}</main>;
  const s = d.summary;
  const tills = orderTills(d.data).filter((x) => x.state !== 'off');

  return (
    <main className="page">
      <h1>
        <Icon name="till" size={26} />
        {t('Tills activity')}
      </h1>
      <p className="muted">{t('Is each till working, who is at it, and what it has sold today. Click a till to watch it live.')}</p>

      <div className="stats" data-testid="tills-summary">
        <div className="card stat">
          <div className="muted">{t('Tills answering')}</div>
          <div className="big-number num">{t('{n} of {total}', { n: s.online, total: s.tills })}</div>
          {s.away + s.offline > 0 && <div className="muted">{t('{n} not answering', { n: s.away + s.offline })}</div>}
        </div>
        <div className="card stat">
          <div className="muted">{t('Registers open')}</div>
          <div className="big-number num">{s.registersOpen}</div>
        </div>
        <div className="card stat">
          <div className="muted">{t('Sales today')}</div>
          <div className="big-number num">{s.salesToday}</div>
          <div className="muted num">{fmtLbp(s.totalTodayLbp)}</div>
        </div>
        <div className="card stat">
          <div className="muted">{t('Needing a look')}</div>
          <div className="big-number num" style={s.withAlerts > 0 ? { color: 'var(--danger)' } : undefined}>
            {s.withAlerts}
          </div>
        </div>
      </div>

      {tills.length === 0 ? (
        <div className="card empty">{t('This branch has no tills set up yet. An admin adds them in Settings → Tills.')}</div>
      ) : (
        <div className="till-cards">
          {tills.map((x) => (
            <Link
              key={x.id}
              to={`/tills/${x.id}`}
              className={`card till-card${x.alerts.length > 0 ? ' needs-look' : ''}`}
              data-testid="till-card"
              data-till={x.code}
            >
              <div className="till-card-head">
                <strong className="till-name">{x.name}</strong>
                <StateChip state={x.state} />
              </div>
              <div className="muted">
                {x.register
                  ? t('Register open for {time}, opened by {name}', {
                      time: openFor(x.register.openMinutes),
                      name: x.register.openedBy ?? '–',
                    })
                  : t('Register closed')}
              </div>
              <div className="till-card-figures">
                <div>
                  <div className="num till-figure">{x.today.sales}</div>
                  <div className="muted small">{t('sales today')}</div>
                </div>
                <div>
                  <div className="num till-figure">{fmtLbp(x.today.totalLbp)}</div>
                  <div className="muted small">{t('taken today')}</div>
                </div>
              </div>
              <div className="muted small">
                {x.today.lastSaleAt
                  ? t('Last sale {ago} ({time})', { ago: ago(x.today.lastSaleAt), time: clockTime(x.today.lastSaleAt) })
                  : t('No sale yet today')}
              </div>
              <div className="muted small">
                {x.state === 'online' ? t('Answering now') : t('Last answered {ago}', { ago: ago(x.lastHeardAt) })}
              </div>
              {x.alerts.length > 0 && (
                <ul className="till-alerts">
                  {x.alerts.map((a) => (
                    <li key={a}>
                      <Icon name="info" size={16} /> {t(ALERT_TEXT[a])}
                    </li>
                  ))}
                </ul>
              )}
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
