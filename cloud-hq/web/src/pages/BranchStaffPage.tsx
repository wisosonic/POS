import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, get, patch, post } from '../lib/api';
import { useT } from '../lib/lang';

type Account = {
  id: number;
  username: string;
  name: string;
  role: 'manager' | 'admin';
  active: boolean;
  mustResetPassword: boolean;
  branchIds: number[];
};
type Branch = { id: number; code: string; name: string; active: boolean };

/**
 * The managers and admins of the branches (docs/12 §36). They are made here, assigned to the branches they work at, and sent to those branches, where they
 * sign in even when HQ is away. Cashiers are made at each branch. A password set here is temporary: the person chooses their own at the first sign-in.
 */
export function BranchStaffPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['branch-staff'], queryFn: () => get<{ data: Account[] }>('/branch-staff').then((r) => r.data) });
  const branchList = useQuery({ queryKey: ['branches-all'], queryFn: () => get<{ data: Branch[] }>('/branches').then((r) => r.data) });
  const branches = (branchList.data ?? []).filter((b) => b.active);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'manager' | 'admin'>('manager');
  const [password, setPassword] = useState('');
  const [chosen, setChosen] = useState<number[]>([]);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['branch-staff'] });
  const fail = (e: unknown) => {
    setNotice('');
    setError(e instanceof ApiError ? e.message : t('That could not be done.'));
  };

  const create = useMutation({
    mutationFn: () => post('/branch-staff', { username: username.trim(), name: name.trim(), role, password, branchIds: chosen }),
    onSuccess: async () => {
      setNotice(
        t('Account made for {name}. Give them the temporary password; they choose their own at the branch.', { name: name.trim() }),
      );
      setError('');
      setUsername('');
      setName('');
      setPassword('');
      setChosen([]);
      await refresh();
    },
    onError: fail,
  });
  const change = useMutation({
    mutationFn: ({ a, body }: { a: Account; body: object }) => patch(`/branch-staff/${a.id}`, body),
    onSuccess: () => {
      setError('');
      return refresh();
    },
    onError: fail,
  });
  const reset = useMutation({
    mutationFn: ({ a, pw }: { a: Account; pw: string }) => post(`/branch-staff/${a.id}/password`, { password: pw }),
    onSuccess: (_r, v) => {
      setError('');
      setNotice(t('New temporary password set for {name}. They must choose their own at next sign-in.', { name: v.a.name }));
      return refresh();
    },
    onError: fail,
  });

  const toggle = (ids: number[], id: number) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate();
  }
  function askReset(a: Account) {
    const pw = window.prompt(
      t('A temporary password for {name} (at least 12 characters). They must choose their own after it.', { name: a.name }),
    );
    if (pw) reset.mutate({ a, pw });
  }

  return (
    <div className="stack">
      <h1>{t('Branch accounts')}</h1>
      <p className="muted">
        {t('Managers and admins of the branches are made here and sent to the branches they work at. Cashiers are made at each branch.')}
      </p>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {notice && <div className="banner ok">{notice}</div>}
      <section className="card">
        {list.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : (list.data ?? []).length === 0 ? (
          <p className="muted">{t('No branch accounts yet.')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Name')}</th>
                  <th>{t('Role')}</th>
                  <th>{t('Branches')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(list.data ?? []).map((a) => (
                  <tr key={a.id} className={a.active ? '' : 'off'} data-testid="branch-staff-row">
                    <td>
                      <strong>{a.name}</strong> <span className="muted">{a.username}</span>
                      {a.mustResetPassword && <span className="pill"> {t('temporary password')}</span>}
                      {!a.active && <span className="pill bad"> {t('closed')}</span>}
                    </td>
                    <td>
                      <select
                        value={a.role}
                        onChange={(e) => change.mutate({ a, body: { role: e.target.value } })}
                        aria-label={t('Role of {name}', { name: a.name })}
                      >
                        <option value="manager">{t('Manager')}</option>
                        <option value="admin">{t('Admin')}</option>
                      </select>
                    </td>
                    <td>
                      {branches.map((b) => (
                        <label key={b.id} className="check">
                          <input
                            type="checkbox"
                            checked={a.branchIds.includes(b.id)}
                            disabled={a.branchIds.length === 1 && a.branchIds.includes(b.id)}
                            onChange={() => change.mutate({ a, body: { branchIds: toggle(a.branchIds, b.id) } })}
                          />{' '}
                          {b.name}
                        </label>
                      ))}
                    </td>
                    <td className="actions">
                      <button className="btn" onClick={() => askReset(a)}>
                        {t('New password')}
                      </button>
                      <button className="btn ghost" onClick={() => change.mutate({ a, body: { active: !a.active } })}>
                        {a.active ? t('Close account') : t('Reopen')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <form className="card" onSubmit={submit}>
        <h2>{t('Add a branch account')}</h2>
        <div className="row">
          <label className="field">
            {t('Name to sign in with')}
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" required />
          </label>
          <label className="field">
            {t('Full name')}
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" required />
          </label>
          <label className="field">
            {t('Role')}
            <select value={role} onChange={(e) => setRole(e.target.value as 'manager' | 'admin')}>
              <option value="manager">{t('Manager')}</option>
              <option value="admin">{t('Admin')}</option>
            </select>
          </label>
          <label className="field">
            {t('Temporary password (at least 12 characters)')}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
          </label>
        </div>
        <fieldset>
          <legend>{t('Works at')}</legend>
          {branches.map((b) => (
            <label key={b.id} className="check">
              <input type="checkbox" checked={chosen.includes(b.id)} onChange={() => setChosen(toggle(chosen, b.id))} /> {b.name}
            </label>
          ))}
        </fieldset>
        <button className="btn primary" disabled={create.isPending || chosen.length === 0}>
          {t('Add account')}
        </button>
      </form>
    </div>
  );
}
