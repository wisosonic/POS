import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, get, patch, post } from '../lib/api';
import { ago } from '../lib/format';
import { useT } from '../lib/lang';
import { isAdmin, type Me } from '../lib/session';

type Branch = {
  id: number;
  code: string;
  name: string;
  kind: 'sale' | 'stock';
  active: boolean;
  connected: boolean;
  enrolPending: boolean;
  /** null normally; 'needed': HQ refuses a different server; 'pending' and 'running': the history is being put back (docs/24). */
  restoreState: 'needed' | 'pending' | 'running' | null;
  lastSeenAt: string | null;
};
type Issued = { branchName: string; code: string; expiresAt: string; replacement?: boolean };

type JoinRequest = {
  id: number;
  name: string;
  kind: 'sale' | 'stock';
  codeWanted: string | null;
  note: string | null;
  fromAddress: string | null;
  status: string;
  createdAt: string;
};

/** A short code made from the name, for the admin to confirm or change. */
const suggestCode = (r: JoinRequest) =>
  r.codeWanted ??
  (r.name
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 5)
    .toUpperCase() ||
    `B${r.id}`);

/**
 * Branches that asked to join from their own setup wizard (docs/12 §26). An admin accepts (the branch is created and connects by itself) or declines
 * (with a reason the branch is shown). Anyone who may see HQ sees the list; only an admin decides. Shown only while something is waiting.
 */
function JoinRequests({ admin, onChanged }: { admin: boolean; onChanged: () => Promise<unknown> }) {
  const t = useT();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['branch-requests'],
    queryFn: () => get<{ data: JoinRequest[] }>('/branch-requests').then((r) => r.data.filter((x) => x.status === 'pending')),
    refetchInterval: 15_000,
    staleTime: 0, // a waiting request must show the moment the page opens (the screen's usual 30 s cache would hide a new one)
  });
  const [open, setOpen] = useState<{ id: number; mode: 'accept' | 'decline' } | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'sale' | 'stock'>('sale');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const done = async () => {
    setOpen(null);
    setError('');
    await queryClient.invalidateQueries({ queryKey: ['branch-requests'] });
    await onChanged();
  };
  const accept = useMutation({
    mutationFn: (id: number) => post(`/branch-requests/${id}/accept`, { code: code.trim(), name: name.trim(), kind }),
    onSuccess: done,
    onError: (e) => setError(e instanceof ApiError ? e.message : t('The request could not be accepted.')),
  });
  const decline = useMutation({
    mutationFn: (id: number) => post(`/branch-requests/${id}/decline`, reason.trim() ? { reason: reason.trim() } : {}),
    onSuccess: done,
    onError: (e) => setError(e instanceof ApiError ? e.message : t('The request could not be declined.')),
  });

  const rows = list.data ?? [];
  if (rows.length === 0) return null;

  function start(r: JoinRequest, mode: 'accept' | 'decline') {
    setOpen({ id: r.id, mode });
    setCode(suggestCode(r));
    setName(r.name);
    setKind(r.kind);
    setReason('');
    setError('');
  }

  return (
    <section className="card highlight" data-testid="join-requests">
      <h2>{t('Branches asking to join')}</h2>
      <p className="muted small">
        {t(
          'These branches sent a request from their own setup page. Accepting creates the branch and connects it; until then it cannot add tills.',
        )}
      </p>
      {rows.map((r) => (
        <div key={r.id} className="stack" data-testid="join-request" style={{ borderTop: '1px solid var(--line, #ddd)', paddingTop: 8 }}>
          <div>
            <strong>{r.name}</strong> <span className="pill">{r.kind === 'stock' ? t('Stock (warehouse)') : t('Shop')}</span>
            {r.codeWanted && (
              <span className="muted">
                {' '}
                {t('wants the code')} {r.codeWanted}
              </span>
            )}
          </div>
          {r.note && <div className="muted">{r.note}</div>}
          <div className="muted small">
            {t('Asked {when}', { when: ago(r.createdAt) })}
            {r.fromAddress ? ` · ${r.fromAddress}` : ''}
          </div>

          {admin && open?.id !== r.id && (
            <div className="actions">
              <button className="btn primary" onClick={() => start(r, 'accept')} data-testid="join-accept">
                {t('Accept…')}
              </button>
              <button className="btn ghost" onClick={() => start(r, 'decline')} data-testid="join-decline">
                {t('Decline…')}
              </button>
            </div>
          )}

          {admin && open?.id === r.id && open.mode === 'accept' && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                accept.mutate(r.id);
              }}
            >
              <label className="field">
                {t('Short code (1 to 8 letters or digits)')}
                <input value={code} onChange={(e) => setCode(e.target.value)} maxLength={8} data-testid="join-code" />
              </label>
              <label className="field grow">
                {t('Name')}
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} data-testid="join-name" />
              </label>
              <label className="field">
                {t('Kind')}
                <select value={kind} onChange={(e) => setKind(e.target.value as 'sale' | 'stock')}>
                  <option value="sale">{t('Shop (has tills)')}</option>
                  <option value="stock">{t('Stock (warehouse, no tills)')}</option>
                </select>
              </label>
              <div className="actions">
                <button
                  className="btn primary"
                  type="submit"
                  disabled={accept.isPending || !code.trim() || !name.trim()}
                  data-testid="join-accept-confirm"
                >
                  {t('Accept this branch')}
                </button>
                <button className="btn ghost" type="button" onClick={() => setOpen(null)}>
                  {t('Cancel')}
                </button>
              </div>
            </form>
          )}

          {admin && open?.id === r.id && open.mode === 'decline' && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                decline.mutate(r.id);
              }}
            >
              <label className="field grow">
                {t('Reason (shown to the branch, optional)')}
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} data-testid="join-reason" />
              </label>
              <div className="actions">
                <button className="btn" type="submit" disabled={decline.isPending} data-testid="join-decline-confirm">
                  {t('Decline this request')}
                </button>
                <button className="btn ghost" type="button" onClick={() => setOpen(null)}>
                  {t('Cancel')}
                </button>
              </div>
            </form>
          )}
          {open?.id === r.id && error && (
            <div className="banner warn" role="alert">
              {error}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

/** The one-time code lives only in this component's state: it is shown once and gone when the page is left, as HQ keeps only its hash. */
export function BranchesPage({ me }: { me: Me }) {
  const t = useT();
  const admin = isAdmin(me);
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['branches'], queryFn: () => get<{ data: Branch[] }>('/branches').then((r) => r.data) });
  const [issued, setIssued] = useState<Issued | null>(null);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'sale' | 'stock'>('sale');
  const refresh = () =>
    Promise.all([queryClient.invalidateQueries({ queryKey: ['branches'] }), queryClient.invalidateQueries({ queryKey: ['health'] })]);

  const create = useMutation({
    mutationFn: () =>
      post<{ branch: { name: string }; enrolCode: string; expiresAt: string }>('/branches', { code: code.trim(), name: name.trim(), kind }),
    onSuccess: async (r) => {
      setIssued({ branchName: r.branch.name, code: r.enrolCode, expiresAt: r.expiresAt });
      setCode('');
      setName('');
      setError('');
      await refresh();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('The branch could not be added.')),
  });
  const newCode = useMutation({
    mutationFn: (b: Branch) => post<{ enrolCode: string; expiresAt: string }>(`/branches/${b.id}/enrol-code`).then((r) => ({ b, r })),
    onSuccess: async ({ b, r }) => {
      setIssued({ branchName: b.name, code: r.enrolCode, expiresAt: r.expiresAt });
      setError('');
      await refresh();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('A new code could not be made.')),
  });
  // Replacing a branch's server (docs/24): the old server stops at once and the NEW, fresh server gets the branch's history back from HQ with this code.
  const replace = useMutation({
    mutationFn: (b: Branch) => post<{ enrolCode: string; expiresAt: string }>(`/branches/${b.id}/replace`).then((r) => ({ b, r })),
    onSuccess: async ({ b, r }) => {
      setIssued({ branchName: b.name, code: r.enrolCode, expiresAt: r.expiresAt, replacement: true });
      setError('');
      await refresh();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('The server could not be replaced.')),
  });
  const toggle = useMutation({
    mutationFn: (b: Branch) => patch(`/branches/${b.id}`, { active: !b.active }),
    onSuccess: () => refresh(),
    onError: (e) => setError(e instanceof ApiError ? e.message : t('The branch could not be changed.')),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate();
  }

  return (
    <div className="stack">
      <h1>{t('Branches')}</h1>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}

      {issued && (
        <section className="card highlight" data-testid="enrol-code">
          <h2>
            {issued.replacement
              ? t('Replacement code for {name}', { name: issued.branchName })
              : t('One-time code for {name}', { name: issued.branchName })}
          </h2>
          <p className="code">{issued.code}</p>
          <p>
            {issued.replacement
              ? t(
                  'Type it on the NEW server (Settings → HQ link, “I have a one-time code from HQ”). The new server must be a fresh install: it takes this branch’s history back from HQ and records nothing until that has finished. It works once, until {date}. HQ keeps only a scrambled copy, so write it down now: it cannot be shown again.',
                  { date: new Date(issued.expiresAt).toLocaleString() },
                )
              : t(
                  'Type it at the branch (Settings → HQ link, “I have a one-time code from HQ”) together with HQ’s address. It works once, until {date}. HQ keeps only a scrambled copy, so write it down now: it cannot be shown again.',
                  { date: new Date(issued.expiresAt).toLocaleString() },
                )}
          </p>
          <button className="btn" onClick={() => setIssued(null)}>
            {t('I have it')}
          </button>
        </section>
      )}

      <JoinRequests admin={admin} onChanged={refresh} />

      <section className="card">
        {list.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Branch')}</th>
                  <th>{t('Kind')}</th>
                  <th>{t('State')}</th>
                  <th>{t('Last heard')}</th>
                  {admin && <th />}
                </tr>
              </thead>
              <tbody>
                {(list.data ?? []).map((b) => (
                  <tr key={b.id} data-testid="branch-row">
                    <td>
                      <strong>{b.name}</strong> <span className="muted">{b.code}</span>
                    </td>
                    <td>{b.kind === 'stock' ? t('Stock (warehouse)') : t('Shop')}</td>
                    <td>
                      {!b.active ? (
                        <span className="pill bad">{t('closed')}</span>
                      ) : b.restoreState === 'needed' ? (
                        <span className="pill bad" data-testid="restore-state">
                          {t('refused: not the server HQ knows')}
                        </span>
                      ) : b.restoreState === 'pending' ? (
                        <span className="pill warn" data-testid="restore-state">
                          {t('waiting for the new server')}
                        </span>
                      ) : b.restoreState === 'running' ? (
                        <span className="pill warn" data-testid="restore-state">
                          {t('restoring its history…')}
                        </span>
                      ) : b.connected ? (
                        <span className="pill ok">{t('connected')}</span>
                      ) : b.enrolPending ? (
                        <span className="pill">{t('waiting for its code')}</span>
                      ) : (
                        <span className="pill bad">{t('not connected')}</span>
                      )}
                    </td>
                    <td>{b.connected ? ago(b.lastSeenAt) : '—'}</td>
                    {admin && (
                      <td className="actions">
                        {!b.connected && b.active && !b.restoreState && (
                          <button className="btn" onClick={() => newCode.mutate(b)} disabled={newCode.isPending}>
                            {t('New code')}
                          </button>
                        )}
                        {b.active && (b.connected || b.restoreState) && (
                          <button
                            className="btn ghost"
                            data-testid="replace-server"
                            disabled={replace.isPending}
                            onClick={() => {
                              if (
                                window.confirm(
                                  t(
                                    'Replace the server of {name}? Its old server stops working at once. The new server must be a fresh install: it connects with the code you are about to see and gets this branch’s sales, stock and registers back from HQ. The shop’s accounts, tills and settings are not at HQ and have to be set up again there.',
                                    { name: b.name },
                                  ),
                                )
                              )
                                replace.mutate(b);
                            }}
                          >
                            {t('Replace server…')}
                          </button>
                        )}
                        <button className="btn ghost" onClick={() => toggle.mutate(b)} disabled={toggle.isPending}>
                          {b.active ? t('Close') : t('Reopen')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {(list.data ?? []).length === 0 && <p className="muted">{t('No branches yet.')}</p>}
          </div>
        )}
      </section>

      {admin ? (
        <form className="card" onSubmit={submit}>
          <h2>{t('Add a branch')}</h2>
          <div className="row">
            <label className="field">
              {t('Short code (1 to 8 letters or digits)')}
              <input value={code} onChange={(e) => setCode(e.target.value)} maxLength={8} />
            </label>
            <label className="field grow">
              {t('Name')}
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
            </label>
            <label className="field">
              {t('Kind')}
              <select value={kind} onChange={(e) => setKind(e.target.value as 'sale' | 'stock')}>
                <option value="sale">{t('Shop (has tills)')}</option>
                <option value="stock">{t('Stock (warehouse, no tills)')}</option>
              </select>
            </label>
          </div>
          <p className="muted small">{t('The kind cannot be changed once the branch has connected.')}</p>
          <button className="btn primary" type="submit" disabled={create.isPending || code.trim() === '' || name.trim() === ''}>
            {t('Add and make its code')}
          </button>
        </form>
      ) : (
        <p className="muted">{t('Only an admin adds or closes branches.')}</p>
      )}
    </div>
  );
}
