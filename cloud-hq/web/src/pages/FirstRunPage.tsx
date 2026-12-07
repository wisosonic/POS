import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { ApiError, api, get, post } from '../lib/api';
import { useT } from '../lib/lang';
import type { Me } from '../lib/session';
import { isAdmin } from '../lib/session';
import { DatabaseChoice } from './DatabaseChoice';
import { parseRate } from './RatesPage';

type SetupState = { needsSetup: boolean; fromThisMachine: boolean };
type Step = 'owner' | 'rate' | 'ready';
type LoginAnswer = { token: string; user: { id: number; username: string; name: string; role: Me['role']; mustResetPassword: boolean } };
type BackupStatus = { configured: boolean; encrypted: boolean; hasSecondCopy: boolean };

const STEPS: Step[] = ['owner', 'rate', 'ready'];

/**
 * First run of a new HQ (docs/23-first-run.md §7): the owner's account, the chain's exchange rate, and what to do next. The page keeps no state of its own:
 * each step uses the same routes as its own page, so anything skipped is done there later, and a reload carries on (an HQ with no accounts starts at
 * step 1, a signed-in admin at step 2). The first admin is made on the HQ machine itself; HQ refuses it anywhere else, the public address included.
 */
export function FirstRunPage({ me, onSignedIn }: { me: Me | null; onSignedIn: (token: string, me: Me) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const state = useQuery({
    queryKey: ['setup-state'],
    queryFn: () => api<SetupState>('GET', '/setup/state', undefined, { auth: false }),
    staleTime: 0,
    retry: false,
  });
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('owner');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [rate, setRate] = useState('');

  const loading = (
    <main className="center">
      <p className="muted">{t('Loading…')}</p>
    </main>
  );
  if (state.isLoading) return loading;
  const needsSetup = state.data?.needsSetup === true;
  const signedInAdmin = me !== null && isAdmin(me);
  // An HQ that already has accounts is for signing in, unless an admin is part-way through this very page.
  if (state.isError || (!needsSetup && !signedInAdmin && step === null)) return <Navigate to="/login" replace />;
  // A signed-in admin carries on at the rate, which is also where a freshly made owner lands (the screen changes as soon as the sign-in is recorded).
  const shown: Step = step ?? (signedInAdmin ? 'rate' : 'owner');

  async function makeOwner(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!fullName.trim()) return setError(t('Type your name.'));
    if (password.length < 12) return setError(t('Use a password of at least 12 characters. A long sentence is best.'));
    if (password !== again) return setError(t('The two passwords are not the same.'));
    setBusy(true);
    try {
      await api('POST', '/setup/admin', { username: username.trim(), name: fullName.trim(), password }, { auth: false });
      const r = await api<LoginAnswer>('POST', '/auth/login', { username: username.trim(), password }, { auth: false });
      setPassword('');
      setAgain('');
      setStep('rate'); // the screen changes as soon as the sign-in is recorded, so the step is chosen first
      onSignedIn(r.token, {
        id: r.user.id,
        username: r.user.username,
        name: r.user.name,
        role: r.user.role,
        mustResetPassword: r.user.mustResetPassword,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('The owner’s account could not be made. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function saveRate(e: FormEvent) {
    e.preventDefault();
    setError('');
    const value = parseRate(rate);
    if (value === null) return setError(t('Type how many lira one dollar is worth, in whole numbers, for example 90,000.'));
    setBusy(true);
    try {
      await post('/exchange-rates', { rateLbpPerUsd: value });
      setStep('ready');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('The rate could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  const card = { display: 'grid', gap: 12, padding: 16, maxWidth: 560, width: '100%' } as const;
  const header = (
    <>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <LanguageSwitch />
      </div>
      <h1>{t('Set up HQ')}</h1>
      <p className="muted" data-testid="first-run-step">
        {t('Step {n} of {total}', { n: String(STEPS.indexOf(shown) + 1), total: String(STEPS.length) })}
      </p>
    </>
  );
  const errorBox = error && (
    <div className="banner warn" role="alert">
      {error}
    </div>
  );

  if (shown === 'owner') {
    return (
      <main className="center" data-testid="first-run">
        <div className="stack" style={{ maxWidth: 560, width: '100%' }}>
          {header}
          {!state.data?.fromThisMachine ? (
            <section className="card" style={card} data-testid="first-run-elsewhere">
              <h2>{t('Open this page on the HQ machine')}</h2>
              <p>
                {t(
                  'This HQ has no accounts yet. The first admin can only be made on the HQ machine itself, never through the public address: open http://127.0.0.1:4000/first-run there (or through an SSH tunnel to it).',
                )}
              </p>
              <div>
                <Link className="btn" to="/login">
                  {t('Back to sign in')}
                </Link>
              </div>
            </section>
          ) : (
            <>
              <DatabaseChoice />
              <form className="card" style={card} onSubmit={(e) => void makeOwner(e)} data-testid="first-run-owner">
                <h2>{t('Make the owner’s account')}</h2>
                <p>
                  {t(
                    'This account can do everything at HQ. Keep its password somewhere safe: it can only be reset on the HQ machine. Everyone else gets their own account later (Staff), never a shared one.',
                  )}
                </p>
                {errorBox}
                <label className="field">
                  {t('Your name')}
                  <input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    maxLength={120}
                    autoComplete="name"
                    autoFocus
                    data-testid="first-run-fullname"
                  />
                </label>
                <label className="field">
                  {t('Sign-in name')}
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    maxLength={40}
                    autoComplete="username"
                    spellCheck={false}
                    data-testid="first-run-username"
                  />
                  <span className="muted small">{t('3 to 40 letters, digits, dot, dash or underscore.')}</span>
                </label>
                <label className="field">
                  {t('Password')}
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    data-testid="first-run-password"
                  />
                  <span className="muted small">{t('At least 12 characters.')}</span>
                </label>
                <label className="field">
                  {t('Password again')}
                  <input
                    type="password"
                    value={again}
                    onChange={(e) => setAgain(e.target.value)}
                    autoComplete="new-password"
                    data-testid="first-run-password2"
                  />
                </label>
                <div>
                  <button className="btn primary" type="submit" disabled={busy} data-testid="first-run-make-owner">
                    {busy ? t('Making…') : t('Make the account')}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </main>
    );
  }

  if (shown === 'rate') {
    return (
      <main className="center" data-testid="first-run">
        <div className="stack" style={{ maxWidth: 560, width: '100%' }}>
          {header}
          <form className="card" style={card} onSubmit={(e) => void saveRate(e)} data-testid="first-run-rate">
            <h2>{t('The chain’s exchange rate')}</h2>
            <p>
              {t(
                'How many lira one dollar is worth today. Every shop sells dollar-priced products at this rate, and the online shop cannot show prices without one. You change it later on the Exchange rate page.',
              )}
            </p>
            {errorBox}
            <label className="field">
              {t('Lira for one dollar')}
              <input
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                inputMode="numeric"
                placeholder="90,000"
                dir="ltr"
                autoFocus
                data-testid="first-run-rate-input"
              />
            </label>
            <div className="actions">
              <button className="btn primary" type="submit" disabled={busy} data-testid="first-run-rate-save">
                {busy ? t('Saving…') : t('Save and continue')}
              </button>
              <button className="btn ghost" type="button" onClick={() => setStep('ready')} data-testid="first-run-rate-later">
                {t('Later')}
              </button>
            </div>
          </form>
        </div>
      </main>
    );
  }

  return (
    <main className="center" data-testid="first-run">
      <div className="stack" style={{ maxWidth: 560, width: '100%' }}>
        {header}
        <Ready onFinish={() => navigate('/', { replace: true })} />
      </div>
    </main>
  );
}

/** The last step: is HQ backed up, and what to do next. */
function Ready({ onFinish }: { onFinish: () => void }) {
  const t = useT();
  const backups = useQuery({ queryKey: ['backups'], queryFn: () => get<BackupStatus>('/backups'), staleTime: 0, retry: false });
  const b = backups.data;
  const card = { display: 'grid', gap: 10, padding: 16, maxWidth: 560, width: '100%' } as const;
  return (
    <div className="stack" data-testid="first-run-ready">
      <section className="card" style={card}>
        <h2>{t('HQ is ready')}</h2>
        {backups.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : !b ? (
          <p className="muted">{t('The backup state could not be read. Open the Backups page.')}</p>
        ) : !b.configured ? (
          <div className="banner warn" data-testid="first-run-backups">
            {t(
              'HQ is not making backups yet. It holds the whole chain, so set BACKUP_DIR (and a passphrase) before real data arrives: manual 2, Part 7.',
            )}
          </div>
        ) : !b.encrypted || !b.hasSecondCopy ? (
          <div className="banner warn" data-testid="first-run-backups">
            {t('HQ makes backups, but {problem}. Check the Backups page.', {
              problem: !b.encrypted ? t('they are not encrypted') : t('there is no second copy in another place'),
            })}
          </div>
        ) : (
          <div className="banner ok" data-testid="first-run-backups">
            {t('HQ makes encrypted backups, with a second copy.')}
          </div>
        )}
      </section>

      <section className="card" style={card}>
        <h2>{t('Next')}</h2>
        <ul style={{ margin: 0, paddingInlineStart: 20, display: 'grid', gap: 6 }}>
          <li>
            <Link to="/branches" data-testid="first-run-branches">
              {t('Bring the shops in')}
            </Link>{' '}
            <span className="muted">
              {t('(a shop asks to join from its own setup page and you accept it here, or you add it and give its installer a code)')}
            </span>
          </li>
          <li>
            <Link to="/catalog">{t('Load the products')}</Link>{' '}
            <span className="muted">{t('(Import: a spreadsheet, checked before anything is saved)')}</span>
          </li>
          <li>
            <Link to="/staff">{t('Add the other people')}</Link> <span className="muted">{t('(one account each)')}</span>
          </li>
        </ul>
        <p className="muted">
          {t('Installers type HQ’s public address (for example https://hq.yourshop.com) at each shop, not the one used on this page.')}
        </p>
        <div>
          <button className="btn primary" onClick={onFinish} data-testid="first-run-finish">
            {t('Go to the overview')}
          </button>
        </div>
      </section>
    </div>
  );
}
