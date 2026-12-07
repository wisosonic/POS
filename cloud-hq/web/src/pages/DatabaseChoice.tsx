import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api } from '../lib/api';
import { useT } from '../lib/lang';

type DatabaseState = { canChange: boolean; database?: string; engine?: string };
type Engine = 'postgres' | 'mysql';
type TestResult = { ok: true; empty: boolean } | { ok: false; message: string };

/**
 * First run, before the admin: which database this server keeps its data in (docs/25, docs/23). SQLite in a file is the default and needs nothing. Another
 * engine is typed here, tested, and only an empty database that answers can be used; the server then writes the choice down and restarts, and this page
 * carries on from the new, empty database. The password goes to the server and never comes back.
 */
export function DatabaseChoice() {
  const t = useT();
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ['setup-database'],
    queryFn: () => api<DatabaseState>('GET', '/setup/database', undefined, { auth: false }),
    staleTime: 0,
    retry: false,
  });
  const [open, setOpen] = useState(false);
  const [engine, setEngine] = useState<Engine>('postgres');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [ssl, setSsl] = useState<'false' | 'true' | 'no-verify'>('false');
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);

  if (!state.data?.canChange) return null;
  const body = () => ({
    engine,
    host: host.trim(),
    port: port.trim() ? Number(port) : undefined,
    user: user.trim(),
    password,
    name: name.trim(),
    ssl,
  });
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setResult(null); // a changed field must be tested again
    };

  async function test() {
    setError('');
    setBusy(true);
    try {
      setResult(await api<TestResult>('POST', '/setup/database/test', body(), { auth: false }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('The connection could not be tested.'));
    } finally {
      setBusy(false);
    }
  }

  async function use() {
    setError('');
    setBusy(true);
    try {
      await api('POST', '/setup/database', body(), { auth: false });
      setRestarting(true);
      // The server stops and starts again on the new database: wait for it to answer, then carry on with the page from there.
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        try {
          await api('GET', '/setup/state', undefined, { auth: false });
          if (i >= 1) break; // answered after at least one pause: the restart has happened (or is about to; the next read shows which database)
        } catch {
          /* still starting */
        }
      }
      await queryClient.invalidateQueries();
      setRestarting(false);
      setOpen(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('The database could not be saved.'));
      setRestarting(false);
    } finally {
      setBusy(false);
    }
  }

  const ready = result?.ok === true && result.empty;
  return (
    <section
      className="card"
      style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560, width: '100%' }}
      data-testid="first-run-database"
    >
      <h2>{t('Database')}</h2>
      <p data-testid="first-run-database-now">{t('HQ keeps its data in: {database}', { database: state.data.database ?? '' })}</p>
      {restarting && (
        <p className="muted" role="status">
          {t('Restarting on the new database…')}
        </p>
      )}
      {!open && !restarting && (
        <div>
          <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="first-run-database-change">
            {t('Use PostgreSQL or MySQL instead')}
          </button>
        </div>
      )}
      {open && !restarting && (
        <>
          <p>
            {t(
              'Make an empty database on that server first. This page does not create it, and it can only be changed now, before the owner’s account is made.',
            )}
          </p>
          {error && (
            <div className="banner warn" role="alert">
              {error}
            </div>
          )}
          <label className="field">
            {t('Database program')}
            <select value={engine} onChange={(e) => edit(setEngine)(e.target.value as Engine)} data-testid="first-run-db-engine">
              <option value="postgres">PostgreSQL</option>
              <option value="mysql">{t('MySQL or MariaDB')}</option>
            </select>
          </label>
          <label className="field">
            {t('Server address')}
            <input value={host} onChange={(e) => edit(setHost)(e.target.value)} spellCheck={false} data-testid="first-run-db-host" />
          </label>
          <label className="field">
            {t('Port')}
            <input
              value={port}
              onChange={(e) => edit(setPort)(e.target.value)}
              inputMode="numeric"
              placeholder={engine === 'postgres' ? '5432' : '3306'}
              data-testid="first-run-db-port"
            />
            <span className="hint">{t('Leave empty for the usual port.')}</span>
          </label>
          <label className="field">
            {t('Database name')}
            <input value={name} onChange={(e) => edit(setName)(e.target.value)} spellCheck={false} data-testid="first-run-db-name" />
          </label>
          <label className="field">
            {t('User name')}
            <input
              value={user}
              onChange={(e) => edit(setUser)(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              data-testid="first-run-db-user"
            />
          </label>
          <label className="field">
            {t('Password')}
            <input
              type="password"
              value={password}
              onChange={(e) => edit(setPassword)(e.target.value)}
              autoComplete="off"
              data-testid="first-run-db-password"
            />
          </label>
          <label className="field">
            {t('Encrypted connection')}
            <select value={ssl} onChange={(e) => edit(setSsl)(e.target.value as 'false' | 'true' | 'no-verify')}>
              <option value="false">{t('No (the database is on this PC)')}</option>
              <option value="true">{t('Yes, check the certificate')}</option>
              <option value="no-verify">{t('Yes, without checking the certificate')}</option>
            </select>
          </label>
          {result && (
            <div className={result.ok && result.empty ? 'banner ok' : 'banner warn'} role="status" data-testid="first-run-db-result">
              {!result.ok
                ? t('Could not connect: {message}', { message: result.message })
                : result.empty
                  ? t('Connected. The database is empty and ready to use.')
                  : t('Connected, but this database already has tables. Use a new, empty database.')}
            </div>
          )}
          <div className="actions">
            <button
              type="button"
              className="btn"
              onClick={() => void test()}
              disabled={busy || !host.trim() || !user.trim() || !name.trim()}
              data-testid="first-run-db-test"
            >
              {t('Test the connection')}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => void use()}
              disabled={busy || !ready}
              data-testid="first-run-db-use"
            >
              {t('Use this database')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)} disabled={busy}>
              {t('Cancel')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
