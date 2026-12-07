import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { LanguageSwitch } from '../../components/LanguageSwitch';
import { ApiError, get, patch, post } from '../../lib/api';
import { useSession } from '../../store/session';
import { useT } from '../../store/lang';
import { JoinChainWizard, type JoinView } from '../settings/JoinChainWizard';
import { DatabaseChoice } from './DatabaseChoice';

type SetupState = { needsSetup: boolean; fromThisPc: boolean };
type Step = 'admin' | 'shop' | 'chain' | 'ready';
type Network = {
  port: number;
  listening: string;
  answersOtherPcs: boolean;
  https: boolean;
  allowedHosts: string[];
  addresses: { address: string; url: string; allowed: boolean }[];
};
type LinkStatus = { linked: boolean; branch: { code: string; name: string } | null };

const STEPS: Step[] = ['admin', 'shop', 'chain', 'ready'];

/**
 * First run of a new branch server (docs/23-first-run.md): the admin, the shop, a chain or alone, and what to do next, in one flow. The page keeps no state of
 * its own: each step does what its Settings page does, so anything skipped can be done there, and a reload simply carries on (a server with no accounts
 * starts at step 1, a signed-in admin at step 2). The first admin is made on the server PC only; the server refuses it anywhere else.
 */
export function FirstRunPage() {
  const t = useT();
  const navigate = useNavigate();
  const state = useQuery({ queryKey: ['setup-state'], queryFn: () => get<SetupState>('/setup/state'), staleTime: 0, retry: false });
  const status = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const login = useSession((s) => s.login);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // step 1
  const [username, setUsername] = useState('admin');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  // step 2
  const [shopName, setShopName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [width, setWidth] = useState<'42' | '32'>('42');
  // step 3
  const [mode, setMode] = useState<'chain' | 'alone' | null>(null);
  const [rate, setRate] = useState('');

  const fail = (e: unknown, fallback: string) => setError(e instanceof ApiError ? e.message : fallback);

  // Wait for the sign-in to be looked up too: a reload half-way through must not be taken for "nobody is signed in".
  if (state.isLoading || status === 'loading')
    return (
      <main className="page">
        <p className="muted">{t('Loading…')}</p>
      </main>
    );
  const needsSetup = state.data?.needsSetup === true;
  const signedInAdmin = status === 'authenticated' && user?.role === 'admin';
  // A server that already has accounts is for signing in, unless an admin is part-way through this very page.
  if (state.isError || (!needsSetup && !signedInAdmin && step === null)) return <Navigate to="/login" replace />;
  const shown: Step = step ?? (needsSetup ? 'admin' : 'shop');
  const number = STEPS.indexOf(shown) + 1;

  async function makeAdmin(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!fullName.trim()) return setError(t('Type your name.'));
    if (password.length < 10) return setError(t('Use a password of at least 10 characters. A long sentence is best.'));
    if (password !== again) return setError(t('The two passwords are not the same.'));
    setBusy(true);
    try {
      await post('/setup/admin', { username: username.trim(), name: fullName.trim(), password });
      await login(username.trim(), password); // signed in at once, so the next steps can use the admin's own routes
      setPassword('');
      setAgain('');
      setStep('shop');
    } catch (err) {
      fail(err, t('The admin could not be made. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function saveShop(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!shopName.trim()) return setError(t('Type the name of the shop. It is printed on every receipt.'));
    setBusy(true);
    try {
      await patch('/settings', {
        name: shopName.trim(),
        address: address.trim() || null,
        phone: phone.trim() || null,
        receiptWidth: Number(width),
      });
      setStep('chain');
    } catch (err) {
      fail(err, t('The shop details could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  async function saveRate(e: FormEvent) {
    e.preventDefault();
    setError('');
    const value = Number(rate.replace(/[,\s]/g, ''));
    if (!Number.isInteger(value) || value < 1)
      return setError(t('Type the rate in whole Lebanese pounds for one dollar, for example 89,500.'));
    setBusy(true);
    try {
      await post('/exchange-rates', { rateLbpPerUsd: value });
      setStep('ready');
    } catch (err) {
      fail(err, t('The exchange rate could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  const header = (
    <>
      <div className="login-lang">
        <LanguageSwitch />
      </div>
      <h1>
        <Icon name="till" size={26} />
        {t('Set up this server')}
      </h1>
      <p className="muted" data-testid="first-run-step">
        {t('Step {n} of {total}', { n: String(number), total: String(STEPS.length) })}
      </p>
    </>
  );
  const errorBox = error && (
    <div className="warning" role="alert">
      {error}
    </div>
  );
  const card = { display: 'grid', gap: 12, padding: 16, maxWidth: 560 } as const;

  // ---- 1: the admin
  if (shown === 'admin') {
    return (
      <main className="page" data-testid="first-run">
        {header}
        {!state.data?.fromThisPc ? (
          <section className="card" style={card} data-testid="first-run-elsewhere">
            <h2 style={{ margin: 0 }}>{t('Open this page on the server PC')}</h2>
            <p style={{ margin: 0 }}>
              {t(
                'This server has no accounts yet. The first admin can only be made on the server PC itself, so open this page there (http://localhost:3000/first-run).',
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
            <form onSubmit={(e) => void makeAdmin(e)} className="card" style={card} data-testid="first-run-admin">
              <h2 style={{ margin: 0 }}>{t('Make the first admin')}</h2>
              <p style={{ margin: 0 }}>
                {t(
                  'The admin looks after the shop’s settings, users and tills. Keep the password somewhere safe: it can only be reset on the server PC.',
                )}
              </p>
              {errorBox}
              <label className="field">
                {t('Your name')}
                <input
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  maxLength={100}
                  autoComplete="name"
                  autoFocus
                  data-testid="first-run-fullname"
                />
              </label>
              <label className="field">
                {t('Username')}
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  maxLength={32}
                  autoComplete="username"
                  spellCheck={false}
                  data-testid="first-run-username"
                />
                <span className="hint">{t('Letters, digits, dot, dash or underscore (3 to 32).')}</span>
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
                <span className="hint">{t('At least 10 characters.')}</span>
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
              <div className="toolbar" style={{ margin: 0 }}>
                <button className="btn primary big" type="submit" disabled={busy} data-testid="first-run-make-admin">
                  {busy ? t('Making…') : t('Make the admin')}
                </button>
              </div>
            </form>
          </>
        )}
      </main>
    );
  }

  // ---- 2: the shop
  if (shown === 'shop') {
    return (
      <main className="page" data-testid="first-run">
        {header}
        <form onSubmit={(e) => void saveShop(e)} className="card" style={card} data-testid="first-run-shop">
          <h2 style={{ margin: 0 }}>{t('Your shop')}</h2>
          <p style={{ margin: 0 }}>
            {t('These are printed at the top of every receipt. You can change them later in Settings → Shop and receipts.')}
          </p>
          {errorBox}
          <label className="field">
            {t('Name of the shop')}
            <input
              value={shopName}
              onChange={(e) => setShopName(e.target.value)}
              maxLength={100}
              autoFocus
              data-testid="first-run-shop-name"
            />
          </label>
          <label className="field">
            {t('Address (optional)')}
            <input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={200} data-testid="first-run-address" />
          </label>
          <label className="field">
            {t('Phone (optional)')}
            <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} dir="ltr" data-testid="first-run-phone" />
          </label>
          <label className="field">
            {t('Receipt paper')}
            <select value={width} onChange={(e) => setWidth(e.target.value === '32' ? '32' : '42')} data-testid="first-run-width">
              <option value="42">{t('80 mm (the usual one)')}</option>
              <option value="32">{t('58 mm (narrow)')}</option>
            </select>
          </label>
          <div className="toolbar" style={{ margin: 0 }}>
            <button className="btn primary big" type="submit" disabled={busy} data-testid="first-run-shop-next">
              {busy ? t('Saving…') : t('Next')}
            </button>
          </div>
        </form>
      </main>
    );
  }

  // ---- 3: a chain, or alone
  if (shown === 'chain') {
    return (
      <main className="page" data-testid="first-run">
        {header}
        {mode === null && (
          <section className="card" style={card} data-testid="first-run-mode">
            <h2 style={{ margin: 0 }}>{t('Is this shop part of a chain?')}</h2>
            <p style={{ margin: 0 }}>
              {t('In a chain the products, prices and the exchange rate come from the head office (HQ). A shop on its own sets them here.')}
            </p>
            <div className="toolbar" style={{ margin: 0 }}>
              <button className="btn primary big" onClick={() => setMode('chain')} data-testid="first-run-chain">
                {t('Yes, ask HQ to let it join')}
              </button>
              <button className="btn big" onClick={() => setMode('alone')} data-testid="first-run-alone">
                {t('No, it works on its own')}
              </button>
            </div>
          </section>
        )}

        {mode === 'chain' && (
          <>
            <JoinChainWizard onHaveCode={() => navigate('/settings/hq')} onWaiting={() => undefined} />
            <div className="toolbar" style={{ marginBlock: 12 }}>
              <button className="btn" onClick={() => setMode(null)}>
                {t('Back')}
              </button>
              <button className="btn primary" onClick={() => setStep('ready')} data-testid="first-run-continue">
                {t('Continue (HQ can answer later)')}
              </button>
            </div>
          </>
        )}

        {mode === 'alone' && (
          <form onSubmit={(e) => void saveRate(e)} className="card" style={card} data-testid="first-run-rate">
            <h2 style={{ margin: 0 }}>{t('Today’s exchange rate')}</h2>
            <p style={{ margin: 0 }}>
              {t(
                'How many Lebanese pounds one dollar is worth today. Products priced in dollars are sold at this rate, and it is kept with every sale.',
              )}
            </p>
            {errorBox}
            <label className="field">
              {t('Pounds for one dollar')}
              <input
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                inputMode="numeric"
                placeholder="89,500"
                dir="ltr"
                autoFocus
                data-testid="first-run-rate-input"
              />
            </label>
            <div className="toolbar" style={{ margin: 0 }}>
              <button type="button" className="btn" onClick={() => setMode(null)}>
                {t('Back')}
              </button>
              <button className="btn primary big" type="submit" disabled={busy} data-testid="first-run-rate-save">
                {busy ? t('Saving…') : t('Save and continue')}
              </button>
            </div>
          </form>
        )}
      </main>
    );
  }

  // ---- 4: ready
  return (
    <main className="page" data-testid="first-run">
      {header}
      <Ready onFinish={() => navigate('/', { replace: true })} />
    </main>
  );
}

/** The last step: how the other PCs reach this server, where the shop stands with HQ, and what to do next. */
function Ready({ onFinish }: { onFinish: () => void }) {
  const t = useT();
  const network = useQuery({ queryKey: ['setup-network'], queryFn: () => get<Network>('/setup/network'), staleTime: 0 });
  const link = useQuery({ queryKey: ['hq-link'], queryFn: () => get<LinkStatus>('/sync/status'), refetchInterval: 5000 });
  const request = useQuery({ queryKey: ['hq-request'], queryFn: () => get<JoinView>('/sync/request'), refetchInterval: 5000 });
  const n = network.data;
  const waiting = request.data && request.data.state !== 'none';
  const card = { display: 'grid', gap: 10, padding: 16, maxWidth: 640 } as const;
  const first = n?.addresses[0];

  return (
    <div style={{ display: 'grid', gap: 16 }} data-testid="first-run-ready">
      <section className="card" style={card}>
        <h2 style={{ margin: 0 }}>{t('This server is ready')}</h2>
        {link.data?.linked ? (
          <p style={{ margin: 0 }} className="ok-text" data-testid="first-run-chain-state">
            {t('Part of the chain as {name}.', { name: link.data.branch ? `${link.data.branch.name} (${link.data.branch.code})` : '' })}
          </p>
        ) : waiting ? (
          <p style={{ margin: 0 }} data-testid="first-run-chain-state">
            {t('Waiting for HQ to accept this shop. Tills can be added as soon as it does (Settings → HQ link shows where it stands).')}
          </p>
        ) : (
          <p style={{ margin: 0 }} data-testid="first-run-chain-state">
            {t('This shop works on its own.')}
          </p>
        )}
      </section>

      <section className="card" style={card} data-testid="first-run-network">
        <h2 style={{ margin: 0 }}>{t('Other PCs in the shop')}</h2>
        {!n ? (
          <p className="muted" style={{ margin: 0 }}>
            {t('Loading…')}
          </p>
        ) : !n.answersOtherPcs ? (
          <>
            <p style={{ margin: 0 }}>
              {t(
                'Right now this server answers only this PC. That is fine for a shop with one PC. To let the tills on other PCs reach it, the installer sets HOST=0.0.0.0 and ALLOWED_HOSTS=<this PC’s address> in service.env and restarts the service (manual 3, Part 4).',
              )}
            </p>
            {first && (
              <p style={{ margin: 0 }} className="muted">
                {t('This PC’s address on the shop network:')}{' '}
                <strong dir="ltr" className="num">
                  {first.address}
                </strong>
              </p>
            )}
          </>
        ) : n.addresses.length === 0 ? (
          <p style={{ margin: 0 }}>
            {t('No shop network address was found on this PC. Check that it is connected by cable and has a fixed address.')}
          </p>
        ) : (
          <>
            <p style={{ margin: 0 }}>{t('On each till PC, type this as the address of the branch server:')}</p>
            {n.addresses.map((a) => (
              <div key={a.address} data-testid="first-run-address-row">
                <strong dir="ltr" className="num">
                  {a.url}
                </strong>{' '}
                {a.allowed ? (
                  <span className="chip ok">{t('allowed')}</span>
                ) : (
                  <span className="chip warn">{t('add {address} to ALLOWED_HOSTS', { address: a.address })}</span>
                )}
              </div>
            ))}
          </>
        )}
      </section>

      <section className="card" style={card}>
        <h2 style={{ margin: 0 }}>{t('Next')}</h2>
        <ul style={{ margin: 0, paddingInlineStart: 20, display: 'grid', gap: 6 }}>
          <li>
            <Link to="/settings/tills" data-testid="first-run-tills">
              {t('Add the tills')}
            </Link>{' '}
            <span className="muted">{waiting ? t('(possible once HQ accepts this shop)') : t('(one row for each till PC)')}</span>
          </li>
          <li>
            <Link to="/settings/users">{t('Add the managers and cashiers')}</Link>
          </li>
          <li>
            <Link to="/settings/backups">{t('Check the backups')}</Link>
          </li>
        </ul>
        <div>
          <button className="btn primary big" onClick={onFinish} data-testid="first-run-finish">
            {t('Go to the till')}
          </button>
        </div>
      </section>
    </div>
  );
}
