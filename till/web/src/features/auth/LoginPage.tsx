import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { ApiError, get } from '../../lib/api';
import { Icon } from '../../components/Icon';
import { LanguageSwitch } from '../../components/LanguageSwitch';
import { tNow, useT } from '../../store/lang';
import { getTerminalToken } from '../../lib/terminal';
import { useSession } from '../../store/session';

export function LoginPage() {
  const t = useT();
  const status = useSession((s) => s.status);
  const login = useSession((s) => s.login);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [unreachable, setUnreachable] = useState(false);
  const [busy, setBusy] = useState(false);

  // A server with no accounts yet is set up first (docs/23): by itself on the server PC, with a pointer anywhere else. Any answer but "needs setup" changes nothing.
  const setup = useQuery({
    queryKey: ['setup-state'],
    queryFn: () => get<{ needsSetup: boolean; fromThisPc: boolean }>('/setup/state'),
    staleTime: 0,
    retry: false,
  });

  if (status === 'authenticated') return <Navigate to="/" replace />;
  if (setup.data?.needsSetup && setup.data.fromThisPc) return <Navigate to="/first-run" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setUnreachable(false);
    try {
      await login(username.trim(), password);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'LOCKED') setError(err.message);
      else if (err instanceof ApiError && err.isNetwork) {
        setError(tNow('Cannot reach the server. Check that it is running.'));
        setUnreachable(true); // the branch server's address may be wrong: offer the page that sets it
      } else setError(tNow('Wrong username or password.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <div className="login-lang">
        <LanguageSwitch />
      </div>
      <form onSubmit={submit}>
        <div className="login-badge" aria-hidden="true">
          <Icon name="till" size={30} />
        </div>
        <h1>{t('Sign in')}</h1>
        {setup.data?.needsSetup && (
          <div className="warning" role="status" data-testid="needs-setup">
            {t('This server has no accounts yet. Open the first-run page on the server PC to set it up.')}
          </div>
        )}
        <label className="field">
          {t('Username')}
          <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label className="field">
          {t('Password')}
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && (
          <div className="error-text" role="alert">
            {error}
          </div>
        )}
        {unreachable && <Link to="/connection">{t('Check the branch server address')}</Link>}
        {!getTerminalToken() && <Link to="/setup">{t('Set up this computer as a till')}</Link>}
        <button className="btn primary big" type="submit" disabled={busy}>
          {t('Sign in')}
        </button>
      </form>
    </main>
  );
}
