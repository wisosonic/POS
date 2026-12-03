import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { ApiError, get, post } from '../../lib/api';
import { useT } from '../../store/lang';
import { toast } from '../../store/toast';
import { JoinChainWizard } from './JoinChainWizard';

/** What `GET /sync/status` says (branch-server `modules/sync/routes.ts`). The branch's token is never part of it. */
type Control = {
  at: string;
  outcome: { sent: number; mismatched: number; days: string[] } | { skipped: string } | { error: string };
} | null;
type Restore = { state: 'blocked' | 'pending' | 'running' | 'failed'; error: string | null; table: number; tables: number };
type Status = {
  /** Replacing a lost server (docs/24): null normally. */
  restore: Restore | null;
  linked: boolean;
  hqUrl: string | null;
  branch: { code: string; name: string } | null;
  connectedAt: string | null;
  state: 'unlinked' | 'online' | 'offline' | 'refused' | 'incompatible';
  since: string;
  lastOkAt: string | null;
  lastError: string | null;
  control: Control;
  progress: {
    capturing: boolean;
    pending: number;
    snapshot: { tables: { table: string; sent: number; total: number; done: boolean }[]; done: boolean };
    lastPushAt: string | null;
  };
};
type Verify = { pending: number; snapshotDone: boolean; inSync: boolean; tables: { table: string; match: boolean }[] };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '–');

/**
 * Connecting this branch to HQ (docs/12 §7, docs/11). HQ makes a one-time code for the branch (HQ → Branches); the admin types HQ's address and the code
 * here. The branch trades the code for its own token, which is kept on the server and never shown. Once connected, the products, prices and the
 * exchange rate come from HQ, and the branch's sales go up to it. A branch that loses the internet keeps selling and catches up by itself.
 */
export function HqLinkPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ['hq-link'],
    queryFn: () => get<Status>('/sync/status'),
    refetchInterval: 5000,
  });
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [verify, setVerify] = useState<Verify | null>(null);
  // Which way to connect: asking HQ to accept this branch (the wizard) or typing a one-time code HQ made.
  const [withCode, setWithCode] = useState(false);
  // The wizard was waiting for HQ and the branch is now connected: show the last step (add the tills).
  const wasWaiting = useRef(false);
  const markWaiting = useCallback(() => {
    wasWaiting.current = true;
  }, []);
  const joined = wasWaiting.current && status.data?.linked === true;

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['hq-link'] });
  const fail = (e: unknown, fallback: string) => setError(e instanceof ApiError ? e.message : fallback);

  const connect = useMutation({
    mutationFn: () => post<Status>('/sync/connect', { url: url.trim(), code: code.trim() }),
    onSuccess: async (s) => {
      setError('');
      setCode('');
      setVerify(null);
      toast.success(t('Connected to HQ as {name}.', { name: s.branch?.name ?? '' }));
      // The catalog, prices and rate now come from HQ: everything the screens knew about them is out of date.
      await queryClient.invalidateQueries();
    },
    onError: (e) => fail(e, t('Could not connect to HQ.')),
  });
  const resync = useMutation({
    mutationFn: () => post<Status>('/sync/resync'),
    onSuccess: async () => {
      setError('');
      toast.success(t('Sending everything to HQ again.'));
      await refresh();
    },
    onError: (e) => fail(e, t('Could not start sending again.')),
  });
  const disconnect = useMutation({
    mutationFn: () => post<Status>('/sync/disconnect'),
    onSuccess: async () => {
      setError('');
      setVerify(null);
      toast.success(t('Disconnected from HQ.'));
      await queryClient.invalidateQueries();
    },
    onError: (e) => fail(e, t('Could not disconnect.')),
  });
  const check = useMutation({
    mutationFn: () => get<Verify>('/sync/verify'),
    onSuccess: (v) => {
      setError('');
      setVerify(v);
    },
    onError: (e) => {
      setVerify(null);
      fail(e, t('Could not compare with HQ.'));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!url.trim()) return setError(t('Type HQ’s address, for example https://hq.yourshop.com'));
    if (!code.trim()) return setError(t('Type the one-time code HQ made for this branch.'));
    connect.mutate();
  }

  const s = status.data;
  const stateText: Record<Status['state'], string> = {
    unlinked: t('Not connected to HQ.'),
    online: t('Connected, and in step with HQ.'),
    offline: t('HQ cannot be reached right now. The shop keeps selling, and everything is sent as soon as HQ is back.'),
    refused: t('HQ no longer accepts this branch. Ask HQ for a new one-time code and connect again.'),
    incompatible: t('This branch and HQ run versions that cannot work together. Update the older one.'),
  };
  const stateWord: Record<Status['state'], string> = {
    unlinked: t('not connected'),
    online: t('online'),
    offline: t('offline'),
    refused: t('refused'),
    incompatible: t('incompatible'),
  };
  const chip = (state: Status['state']) => (state === 'online' ? 'ok' : state === 'offline' ? 'warn' : 'danger');

  const controlText = (c: Control): string => {
    if (!c) return t('Not checked yet.');
    const o = c.outcome;
    if ('sent' in o)
      return o.mismatched === 0
        ? t('Checked {when}: HQ holds exactly what this branch holds.', { when: when(c.at) })
        : t('Checked {when}: HQ differs from this branch on {n} day(s). Use “Send everything again”.', {
            when: when(c.at),
            n: String(o.mismatched),
          });
    if ('skipped' in o) return t('Not checked yet: something is still being sent.');
    return t('The last check could not be made: {error}', { error: o.error });
  };

  return (
    <main className="page">
      <h1>
        <Icon name="network" size={26} />
        {t('HQ link')}
      </h1>

      {status.isLoading && <p className="muted">{t('Loading…')}</p>}
      {status.isError && (
        <div className="warning" role="alert">
          {t('The connection status could not be read.')}
        </div>
      )}
      {error && (
        <div className="warning" role="alert" style={{ marginBottom: 12 }}>
          {error}
        </div>
      )}

      {s?.restore && (
        <section className="banner warn" style={{ marginBottom: 16, display: 'grid', gap: 6 }} role="alert" data-testid="restore-card">
          <strong>
            {s.restore.state === 'blocked'
              ? t('HQ does not recognise this server')
              : s.restore.state === 'failed'
                ? t('The restore did not finish')
                : t('Restoring this branch’s history from HQ')}
          </strong>
          {s.restore.state === 'blocked' && (
            <span>
              {t(
                'HQ does not recognise this server as the one this branch used before (a different server connected, or an older backup was restored). Nothing is sent to HQ and nothing can be recorded here. An HQ admin has to replace this branch’s server (HQ → Branches → Replace server); a fresh server then gets the history back from HQ.',
              )}
            </span>
          )}
          {(s.restore.state === 'pending' || s.restore.state === 'running') && (
            <span data-testid="restore-progress">
              {t('Table {n} of {total}.', { n: String(Math.min(s.restore.table + 1, s.restore.tables)), total: String(s.restore.tables) })}{' '}
              {t('Nothing can be recorded on this server until it has finished. It carries on by itself after a stop.')}
            </span>
          )}
          {s.restore.state === 'failed' && (
            <>
              <span>{s.restore.error}</span>
              <span>
                {t('This server cannot be used for the branch: install a fresh server and ask HQ to replace this branch’s server again.')}
              </span>
            </>
          )}
        </section>
      )}

      {s && !s.linked && !withCode && <JoinChainWizard onHaveCode={() => setWithCode(true)} onWaiting={markWaiting} />}

      {s && !s.linked && withCode && (
        <form onSubmit={submit} className="card" style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560 }} data-testid="hq-connect">
          <p style={{ margin: 0 }}>
            {t(
              'This branch is not connected to HQ. In HQ, open Branches, add this branch and copy its one-time code, then type HQ’s address and that code here.',
            )}
          </p>
          <label className="field">
            {t('HQ address')}
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://hq.yourshop.com"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              autoFocus
            />
          </label>
          <label className="field">
            {t('One-time code')}
            <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} dir="ltr" />
          </label>
          <p className="muted" style={{ margin: 0 }}>
            {t(
              'Replacing a lost server? HQ → Branches → Replace server gives the code to type here, on a fresh install: the branch’s history comes back from HQ.',
            )}
          </p>
          <p className="muted" style={{ margin: 0 }}>
            {t(
              'After connecting, the products, prices and exchange rate come from HQ, and this branch’s sales go up to it. A branch that already has products of its own cannot be connected: use a fresh install and add the products at HQ.',
            )}
          </p>
          <div className="toolbar" style={{ margin: 0 }}>
            <button type="submit" className="btn primary big" disabled={connect.isPending}>
              {connect.isPending ? t('Connecting…') : t('Connect to HQ')}
            </button>
            <button type="button" className="btn" onClick={() => setWithCode(false)}>
              {t('Ask HQ to let this branch join instead')}
            </button>
          </div>
        </form>
      )}

      {s && s.linked && (
        <>
          {joined && (
            <section className="banner ok" style={{ marginBottom: 16 }} data-testid="join-accepted">
              {t('HQ accepted this branch. It is active now: the next step is to add this shop’s tills.')}{' '}
              <Link to="/settings/terminals">{t('Add the tills')}</Link>
            </section>
          )}
          <section className={`banner ${s.state === 'online' ? 'ok' : 'warn'}`} style={{ marginBottom: 16 }} data-testid="hq-state">
            <span className={`chip ${chip(s.state)}`}>{stateWord[s.state]}</span> {stateText[s.state]}
            {s.lastError && s.state !== 'online' && <div className="muted">{s.lastError}</div>}
          </section>

          <section className="card" style={{ display: 'grid', gap: 8, padding: 16, maxWidth: 640 }}>
            <div>
              {t('Branch at HQ')}: <strong>{s.branch ? `${s.branch.name} (${s.branch.code})` : '–'}</strong>
            </div>
            <div>
              {t('HQ address')}:{' '}
              <span dir="ltr" className="num">
                {s.hqUrl}
              </span>
            </div>
            <div className="muted">{t('Connected since {when}', { when: when(s.connectedAt) })}</div>
            <div className="muted">{t('Last answer from HQ: {when}', { when: when(s.lastOkAt) })}</div>
            <div className="muted">
              {s.progress.pending > 0
                ? t('{n} change(s) are waiting to be sent.', { n: String(s.progress.pending) })
                : t('Nothing is waiting to be sent.')}
            </div>
            {!s.progress.snapshot.done && (
              <div className="muted" data-testid="hq-history">
                {t('Sending the history from before the connection: {sent} of {total} records.', {
                  sent: String(s.progress.snapshot.tables.reduce((n, x) => n + x.sent, 0)),
                  total: String(s.progress.snapshot.tables.reduce((n, x) => n + x.total, 0)),
                })}
              </div>
            )}
            <div className="muted">{controlText(s.control)}</div>
          </section>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBlock: 16 }}>
            <button className="btn" onClick={() => check.mutate()} disabled={check.isPending}>
              {check.isPending ? t('Comparing…') : t('Compare with HQ')}
            </button>
            <button
              className="btn"
              disabled={resync.isPending}
              onClick={() => {
                if (window.confirm(t('Send everything to HQ again? It is safe to repeat, but it can take a while on a big shop.')))
                  resync.mutate();
              }}
            >
              {t('Send everything again')}
            </button>
            <button
              className="btn"
              disabled={disconnect.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    t(
                      'Disconnect this branch from HQ? It keeps everything it has and keeps selling, but it stops sending to HQ and stops receiving prices, products and the exchange rate.',
                    ),
                  )
                )
                  disconnect.mutate();
              }}
            >
              {t('Disconnect from HQ')}
            </button>
          </div>

          {verify && (
            <section className={`banner ${verify.inSync ? 'ok' : 'warn'}`} data-testid="hq-verify">
              {verify.inSync
                ? t('HQ holds exactly what this branch holds.')
                : verify.pending > 0 || !verify.snapshotDone
                  ? t('Not the same yet: some changes are still waiting to be sent.')
                  : t('Different from HQ in: {tables}. Use “Send everything again”.', {
                      tables: verify.tables
                        .filter((x) => !x.match)
                        .map((x) => x.table)
                        .join(', '),
                    })}
            </section>
          )}
        </>
      )}
    </main>
  );
}
