import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { ago, lbp, problemText, problemWord } from '../lib/format';
import { useT } from '../lib/lang';

type Health = {
  status: 'ok' | 'attention';
  backup: { configured: boolean; encrypted: boolean; hasSecondCopy: boolean; lastBackupAt: string | null; problem: string | null };
  branches: {
    id: number;
    code: string;
    name: string;
    kind: 'sale' | 'stock';
    connected: boolean;
    lastSeenAt: string | null;
    pendingChanges: number;
    problems: string[];
  }[];
};
type Totals = { count: number; grossLbp: number; returnsCount: number; returnedLbp: number; netLbp: number; profitLbp: number };
type Alerts = {
  channel: { configured: boolean; lastAttempt: { at: string; ok: boolean } | null };
  open: { id: number; label: string; openedAt: string | null }[];
};
type Overview = {
  from: string;
  branches: ({ branchId: number; code: string; name: string; kind: string; active: boolean; openRegisters: number } & Totals)[];
  totals: Totals;
};

/** The owner's morning page: is everything fine, and what did the chain sell today (what the branches have sent so far). */
export function OverviewPage() {
  const t = useT();
  const health = useQuery({ queryKey: ['health'], queryFn: () => get<Health>('/monitoring/branches'), refetchInterval: 60_000 });
  const alerts = useQuery({ queryKey: ['alerts'], queryFn: () => get<Alerts>('/alerts'), refetchInterval: 60_000 });
  const today = useQuery({ queryKey: ['overview'], queryFn: () => get<Overview>('/reports/overview'), refetchInterval: 60_000 });

  const h = health.data;
  const totals = today.data;
  const problems = (h?.branches ?? []).filter((b) => b.problems.length > 0);
  const figures = new Map((totals?.branches ?? []).map((b) => [b.branchId, b]));

  return (
    <div className="stack">
      <h1>{t('The chain today')}</h1>

      {health.isError && (
        <div className="banner warn" role="alert">
          {t('The chain’s health could not be read.')}
        </div>
      )}
      {h && (
        <section className={`status ${h.status}`} aria-label={t('Health')} data-testid="health">
          <strong>{h.status === 'ok' ? t('Everything is fine.') : t('Something needs a look.')}</strong>
          {h.status !== 'ok' && (
            <ul>
              {problems.map((b) => (
                <li key={b.id}>
                  <strong>{b.name}</strong>: {b.problems.map(problemText).join(' ')}
                </li>
              ))}
              {h.backup.problem && (
                <li>
                  <strong>{t('Backup')}</strong>: {problemText(h.backup.problem)}
                </li>
              )}
            </ul>
          )}
        </section>
      )}

      {totals && (
        <div className="tiles">
          <div className="tile">
            <span className="muted">{t('Sales')}</span>
            <strong>{totals.totals.count.toLocaleString('en-US')}</strong>
          </div>
          <div className="tile">
            <span className="muted">{t('Net sales')}</span>
            <strong>{lbp(totals.totals.netLbp)}</strong>
          </div>
          <div className="tile">
            <span className="muted">{t('Returns')}</span>
            <strong>{lbp(totals.totals.returnedLbp)}</strong>
          </div>
          <div className="tile">
            <span className="muted">{t('Profit')}</span>
            <strong>{lbp(totals.totals.profitLbp)}</strong>
          </div>
        </div>
      )}

      <section className="card">
        <h2>{t('Branches')}</h2>
        {health.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : (h?.branches.length ?? 0) === 0 ? (
          <p className="muted">{t('No branches yet. Add one under Branches.')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Branch')}</th>
                  <th>{t('State')}</th>
                  <th>{t('Last heard')}</th>
                  <th className="num">{t('Sales today')}</th>
                  <th className="num">{t('Net today')}</th>
                  <th className="num">{t('Open tills')}</th>
                </tr>
              </thead>
              <tbody>
                {h!.branches.map((b) => {
                  const f = figures.get(b.id);
                  return (
                    <tr key={b.id} data-testid="branch-row">
                      <td>
                        <strong>{b.name}</strong> <span className="muted">{b.code}</span>
                        <div className="muted small">{b.kind === 'stock' ? t('Stock branch (warehouse)') : t('Shop')}</div>
                      </td>
                      <td>
                        {b.problems.length === 0 ? (
                          <span className="pill ok">{t('Fine')}</span>
                        ) : (
                          b.problems.map((p) => (
                            <span key={p} className="pill bad" title={problemText(p)}>
                              {problemWord(p)}
                            </span>
                          ))
                        )}
                      </td>
                      <td>{b.connected ? ago(b.lastSeenAt) : '—'}</td>
                      <td className="num">{b.kind === 'stock' ? '—' : (f?.count ?? 0).toLocaleString('en-US')}</td>
                      <td className="num">{b.kind === 'stock' ? '—' : lbp(f?.netLbp ?? 0)}</td>
                      <td className="num">{b.kind === 'stock' ? '—' : (f?.openRegisters ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          {t('Figures are what each branch has sent so far today, in Beirut time. A branch that is not heard from may be behind.')}
        </p>
      </section>

      {h && (
        <section className="card">
          <h2>{t('Backup')}</h2>
          <p>
            {h.backup.configured ? (
              <>
                {t('Last backup')} <strong>{ago(h.backup.lastBackupAt)}</strong>
                {h.backup.encrypted ? t(', encrypted') : t(', not encrypted')}
                {h.backup.hasSecondCopy ? t(', with a second copy.') : t(', with no second copy.')}
              </>
            ) : (
              t('HQ is not making backups.')
            )}
          </p>
        </section>
      )}

      {alerts.data && (
        <section className="card" data-testid="alerts">
          <h2>{t('Messages to the owner')}</h2>
          <p>
            {!alerts.data.channel.configured
              ? t('No messages are sent. Set ALERT_WEBHOOK_URL in HQ’s settings file to be told when something is wrong.')
              : alerts.data.channel.lastAttempt && !alerts.data.channel.lastAttempt.ok
                ? t('The last message could not be delivered.')
                : t('A message is sent when a problem lasts more than a few minutes, and when it is over.')}
          </p>
          {alerts.data.open.length > 0 && (
            <ul>
              {alerts.data.open.map((a) => (
                <li key={a.id}>{a.label}</li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
