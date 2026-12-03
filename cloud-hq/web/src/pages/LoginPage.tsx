import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { ApiError, api } from '../lib/api';
import { useT } from '../lib/lang';
import type { Me } from '../lib/session';

type LoginAnswer = { token: string; user: { id: number; username: string; name: string; role: Me['role']; mustResetPassword: boolean } };

export function LoginPage({ onSignedIn }: { onSignedIn: (token: string, me: Me) => void }) {
  const t = useT();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // An HQ with no accounts yet is set up first (docs/23 §7): by itself on the HQ machine, with a pointer anywhere else. Any other answer changes nothing.
  const setup = useQuery({
    queryKey: ['setup-state'],
    queryFn: () => api<{ needsSetup: boolean; fromThisMachine: boolean }>('GET', '/setup/state', undefined, { auth: false }),
    staleTime: 0,
    retry: false,
  });
  if (setup.data?.needsSetup && setup.data.fromThisMachine) return <Navigate to="/first-run" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<LoginAnswer>('POST', '/auth/login', { username, password }, { auth: false });
      onSignedIn(r.token, {
        id: r.user.id,
        username: r.user.username,
        name: r.user.name,
        role: r.user.role,
        mustResetPassword: r.user.mustResetPassword,
      });
    } catch (err) {
      setPassword('');
      setError(err instanceof ApiError ? err.message : t('Could not sign in.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <form className="card narrow" onSubmit={(e) => void submit(e)}>
        <h1>{t('HQ sign in')}</h1>
        {setup.data?.needsSetup && (
          <div className="banner warn" role="status" data-testid="needs-setup">
            {t('This HQ has no accounts yet. Open the first-run page on the HQ machine to set it up.')}
          </div>
        )}
        <label className="field">
          {t('Name')}
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus />
        </label>
        <label className="field">
          {t('Password')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        {error && (
          <div className="banner warn" role="alert">
            {error}
          </div>
        )}
        <div className="actions">
          <button className="btn primary" type="submit" disabled={busy || username.trim() === '' || password === ''}>
            {t('Sign in')}
          </button>
          <LanguageSwitch />
        </div>
      </form>
    </main>
  );
}
