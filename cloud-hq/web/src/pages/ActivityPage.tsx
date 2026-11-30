import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { get } from '../lib/api';
import { ago, agoSeconds, clock, lbp, problemText, problemWord, tillAlertWord, tillStateWord } from '../lib/format';
import { useT } from '../lib/lang';

// The owner's live board (docs/21-till-and-branch-activity.md): every branch's health next to what its tills are doing, refreshed every few seconds. The figures are the branch's own
// status report and come with its age; a branch that has stopped reporting says so instead of showing old figures as if they were now.

type Till = {
  code: string;
  name: string;
  state: string;
  registerOpen: boolean;
  openedBy: string | null;
  salesToday: number;
  totalTodayLbp: number;
  lastSaleAt: string | null;
  alerts: string[];
};
type Report = {
  version: string;
  uptimeSeconds: number;
  today: {
    sales: number;
    totalLbp: number;
    voids: number;
    returns: number;
    returnedLbp: number;
    lastSaleAt: string | null;
    hourlyLbp: number[];
  };
  tillsSummary: {
    tills: number;
    online: number;
    away: number;
    offline: number;
    notSetUp: number;
    registersOpen: number;
    withAlerts: number;
  };
  tills: Till[];
  backup: { configured: boolean; lastBackupAt: string | null; stale: boolean; lastOk: boolean | null };
  outbox: number;
  ageSeconds: number;
};
type Live = {
  id: number;
  code: string;
  name: string;
  kind: 'sale' | 'stock';
  connected: boolean;
  lastSeenAt: string | null;
  pendingChanges: number;
  status: 'ok' | 'attention' | 'silent' | 'neverConnected';
  reasons: string[];
  reportState: 'fresh' | 'stale' | 'none';
  report: Report | null;
};
type Board = {
  generatedAt: string;
  summary: {
    branches: number;
    ok: number;
    attention: number;
    silent: number;
    neverConnected: number;
    reporting: number;
    tillsOnline: number;
    tillsTotal: number;
    registersOpen: number;
    salesToday: number;
    totalTodayLbp: number;
  };
  data: Live[];
};

const RANK = { attention: 0, silent: 1, neverConnected: 2, ok: 3 } as const;
const days = (seconds: number) => Math.floor(seconds / 86_400);

function StatusPill({ status }: { status: Live['status'] }) {
  const t = useT();
  if (status === 'ok') return <span className="pill ok">{t('Fine')}</span>;
  if (status === 'attention') return <span className="pill warn">{t('Needs a look')}</span>;
  if (status === 'silent') return <span className="pill bad">{t('Not heard from')}</span>;
  return <span className="pill">{t('Not connected yet')}</span>;
}

/** The takings in each hour of today, as bars: the shape of the day at a glance. The values are also in the title of each bar. */
function Hours({ values }: { values: number[] }) {
  const t = useT();
  const first = Math.max(0, Math.min(7, ...values.map((v, h) => (v > 0 ? h - 1 : 99))));
  const shown = values.slice(first, 23);
  const peak = Math.max(1, ...shown);
  return (
    <div className="spark" role="img" aria-label={t('Takings for each hour of today')}>
      {shown.map((v, i) => (
        <i
          key={i}
          style={{ blockSize: `${Math.max(2, Math.round((v / peak) * 100))}%` }}
          title={`${String(first + i).padStart(2, '0')}:00 · ${lbp(v)}`}
        />
      ))}
    </div>
  );
}

function BranchCard({ b }: { b: Live }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const r = b.report;
  const sale = b.kind === 'sale';
  return (
    <article
      className={`card branch-card${b.status === 'attention' ? ' needs-look' : b.status === 'silent' ? ' is-silent' : ''}`}
      data-testid="branch-card"
      data-code={b.code}
      data-status={b.status}
    >
      <div className="branch-card-head">
        <div>
          <strong>{b.name}</strong> <span className="muted">{b.code}</span>
          <div className="muted small">{sale ? t('Shop') : t('Stock branch (warehouse)')}</div>
        </div>
        <StatusPill status={b.status} />
      </div>

      {b.reasons.length > 0 && (
        <ul className="reasons">
          {b.reasons.map((x) => (
            <li key={x} title={problemWord(x)}>
              {problemText(x)}
            </li>
          ))}
        </ul>
      )}

      <div className="muted small">
        {b.connected ? t('Last heard {ago}', { ago: ago(b.lastSeenAt) }) : t('Not connected yet')}
        {r && b.reportState !== 'none' ? ` · ${t('Report {ago}', { ago: agoSeconds(r.ageSeconds) })}` : ''}
      </div>

      {!r ? (
        b.connected && <div className="muted">{t('No report from this branch yet.')}</div>
      ) : (
        <>
          {b.reportState === 'stale' && (
            <div className="muted small">{t('The figures below are from its last report and may be out of date.')}</div>
          )}
          {sale ? (
            <div className="branch-figures">
              <div>
                <span className="muted small">{t('Tills answering')}</span>
                <strong>{t('{n} of {total}', { n: r.tillsSummary.online, total: r.tillsSummary.tills })}</strong>
              </div>
              <div>
                <span className="muted small">{t('Registers open')}</span>
                <strong>{r.tillsSummary.registersOpen}</strong>
              </div>
              <div>
                <span className="muted small">{t('Sales today')}</span>
                <strong>{r.today.sales.toLocaleString('en-US')}</strong>
              </div>
            </div>
          ) : (
            <div className="muted">{t('A warehouse has no tills.')}</div>
          )}
          {sale && (
            <>
              <div>
                <span className="muted small">{t('Taken today')}: </span>
                <strong>{lbp(r.today.totalLbp)}</strong>
                <span className="muted small">
                  {' '}
                  · {r.today.lastSaleAt ? t('Last sale {ago}', { ago: ago(r.today.lastSaleAt) }) : t('No sale yet today')}
                </span>
              </div>
              <Hours values={r.today.hourlyLbp} />
              <button type="button" className="linklike" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? t('Hide the tills') : t('Show the tills')}
              </button>
              {open && (
                <ul className="till-list">
                  {r.tills.map((x) => (
                    <li key={x.code} data-testid="till-row">
                      <div className="till-list-head">
                        <span>
                          {x.name} <span className="muted">{x.code}</span>
                        </span>
                        <span
                          className={`pill ${x.state === 'online' ? 'ok' : x.state === 'offline' ? 'bad' : x.state === 'away' ? 'warn' : ''}`}
                        >
                          {tillStateWord(x.state)}
                        </span>
                      </div>
                      <div className="muted small">
                        {x.registerOpen ? t('Open, by {name}', { name: x.openedBy ?? '–' }) : t('Closed')} · {x.salesToday} ·{' '}
                        {lbp(x.totalTodayLbp)} · {t('Last sale')} {x.lastSaleAt ? clock(x.lastSaleAt) : '–'}
                      </div>
                      {x.alerts.map((a) => (
                        <div key={a} className="small" style={{ color: 'var(--warn-text)' }}>
                          {tillAlertWord(a)}
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <div className="muted small">
            {t('Version {v}, running for {time}', {
              v: r.version,
              time:
                days(r.uptimeSeconds) > 0
                  ? t('{n} days', { n: days(r.uptimeSeconds) })
                  : t('{n} h', { n: Math.floor(r.uptimeSeconds / 3600) }),
            })}
            {' · '}
            {r.backup.configured ? t('Backup {ago}', { ago: ago(r.backup.lastBackupAt) }) : t('No backup set up')}
            {' · '}
            {t('Waiting to go to HQ: {n}', { n: r.outbox })}
          </div>
        </>
      )}
    </article>
  );
}

export function ActivityPage() {
  const t = useT();
  const q = useQuery({ queryKey: ['activity'], queryFn: () => get<Board>('/monitoring/activity'), refetchInterval: 5000 });
  const d = q.data;
  const cards = d ? [...d.data].sort((a, b) => RANK[a.status] - RANK[b.status] || a.id - b.id) : [];
  const s = d?.summary;

  return (
    <div className="stack">
      <h1>{t('Branch activity')}</h1>
      <p className="muted">
        {t('Is each branch working, how many of its tills are answering, and what it has sold today. Refreshed every few seconds.')}
      </p>

      {q.isError && (
        <div className="banner warn" role="alert">
          {t('The branches could not be read.')}
        </div>
      )}
      {s && (
        <div className="tiles" data-testid="activity-summary">
          <div className="tile">
            <span className="muted">{t('Branches fine')}</span>
            <strong>{t('{n} of {total}', { n: s.ok, total: s.branches })}</strong>
          </div>
          <div className="tile">
            <span className="muted">{t('Need a look')}</span>
            <strong style={s.attention + s.silent > 0 ? { color: 'var(--bad)' } : undefined}>{s.attention + s.silent}</strong>
          </div>
          <div className="tile">
            <span className="muted">{t('Tills answering')}</span>
            <strong>{t('{n} of {total}', { n: s.tillsOnline, total: s.tillsTotal })}</strong>
          </div>
          <div className="tile">
            <span className="muted">{t('Registers open')}</span>
            <strong>{s.registersOpen}</strong>
          </div>
          <div className="tile">
            <span className="muted">{t('Sales today')}</span>
            <strong>{s.salesToday.toLocaleString('en-US')}</strong>
            <span className="muted small">{lbp(s.totalTodayLbp)}</span>
          </div>
        </div>
      )}
      {s && s.reporting < s.branches - s.neverConnected && (
        <p className="muted small">{t('The totals add up the {n} branches that are reporting now.', { n: s.reporting })}</p>
      )}

      {!d ? (
        <p className="muted">{t('Loading…')}</p>
      ) : cards.length === 0 ? (
        <p className="muted">{t('No branches yet. Add one under Branches.')}</p>
      ) : (
        <div className="branch-cards">
          {cards.map((b) => (
            <BranchCard key={b.id} b={b} />
          ))}
        </div>
      )}
    </div>
  );
}
