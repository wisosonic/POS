import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { connectDatabase } from '@pos/core/connect';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { migrate } from '../../src/db/migrate';
import { seedReference } from '../../src/db/seed';
import { dbSettingsPath } from '../../src/db/settingsFile';
import { testServers, type TestServer } from '../helpers/databases';

// US-setup-db: the first-run page can choose the database (docs/25, docs/23): only on a brand-new server, only from the server PC, only an empty database that
// answers, and the password never comes back. The choice is a file the next start reads; service.env still wins.
const api = '/api/v1';
const servers = await testServers();
const real = (['postgres', 'mysql', 'mariadb'] as const).filter((f) => servers[f]);
let dir: string;
let databasePath: string;
let app: FastifyInstance;
const restart = vi.fn();

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pos-setup-db-'));
  databasePath = join(dir, 'pos.db');
  migrate(databasePath);
  seedReference(databasePath);
  app = await buildApp({ databasePath, logger: false, reports: { worker: false }, sync: { enabled: false, catalogGate: false }, restart });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const post = (url: string, payload: Record<string, unknown>, remoteAddress = '127.0.0.1', headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: `${api}/setup/${url}`, remoteAddress, payload, headers });
const body = (s: Partial<TestServer> & { database?: string }, over: Record<string, unknown> = {}) => ({
  engine: s.engine,
  host: s.host,
  port: s.port,
  user: s.user,
  password: s.password,
  name: s.database,
  ...over,
});
const settingsFile = () => dbSettingsPath(databasePath);

describe('choosing the database on the first-run page (US-setup-db)', () => {
  it('says what is used now, to this PC only', async () => {
    const here = await app.inject({ method: 'GET', url: `${api}/setup/database`, remoteAddress: '127.0.0.1' });
    expect(here.json()).toMatchObject({ canChange: true, engine: 'sqlite' });
    const away = await app.inject({ method: 'GET', url: `${api}/setup/database`, remoteAddress: '192.168.1.50' });
    expect(away.json()).toEqual({ canChange: false }); // not even what is in use
  });

  it('refuses another PC and a proxied request, on both doors', async () => {
    const b = { engine: 'postgres', host: '127.0.0.1', user: 'u', password: 'p', name: 'd' };
    for (const door of ['database/test', 'database']) {
      expect((await post(door, b, '192.168.1.50')).statusCode).toBe(403);
      expect((await post(door, b, '127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })).statusCode).toBe(403);
    }
    expect(existsSync(settingsFile())).toBe(false);
  });

  it('checks what was typed: an engine, a host, a port, a name', async () => {
    const good = { engine: 'postgres', host: '127.0.0.1', port: 5432, user: 'u', password: 'p', name: 'd' };
    for (const bad of [
      { ...good, engine: 'sqlite' },
      { ...good, engine: 'oracle' },
      { ...good, host: '' },
      { ...good, host: 'bad host; drop' },
      { ...good, port: 70000 },
      { ...good, name: 'a name with spaces' },
      { ...good, user: '' },
    ])
      expect((await post('database/test', bad)).statusCode).toBe(400);
  });

  it('an unreachable server is reported plainly, without the password, and nothing is saved', async () => {
    const secret = 'sup3r-secret-pw-xyz';
    const b = { engine: 'postgres', host: '127.0.0.1', port: 1, user: 'u', password: secret, name: 'd' };
    const test = await post('database/test', b);
    expect(test.statusCode).toBe(200);
    expect(test.json().ok).toBe(false);
    expect(test.body).not.toContain(secret);
    const save = await post('database', b);
    expect(save.statusCode).toBe(400);
    expect(save.body).not.toContain(secret);
    expect(existsSync(settingsFile())).toBe(false);
    expect(restart).not.toHaveBeenCalled();
  });

  describe.each(real)('with a real %s server', (flavour) => {
    let name: string;
    let admin: Awaited<ReturnType<typeof connectDatabase>>;
    beforeAll(async () => {
      admin = await connectDatabase(servers[flavour]!);
      name = `pos_t_setup_${Date.now().toString(36)}`;
      await admin.run(
        servers[flavour]!.engine === 'postgres'
          ? `CREATE DATABASE ${name}`
          : `CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
      );
    });
    afterAll(async () => {
      await admin.run(`DROP DATABASE IF EXISTS ${name}`).catch(() => undefined);
      await admin.close?.();
    });

    it('tests an empty database, refuses one that has tables, and a wrong password says so', async () => {
      const s = { ...servers[flavour]!, database: name };
      expect((await post('database/test', body(s))).json()).toEqual({ ok: true, empty: true });
      const wrong = await post('database/test', body(s, { password: 'not-the-password' }));
      expect(wrong.json().ok).toBe(false);
      expect(wrong.body).not.toContain('not-the-password');
      // the base test database already has tables? make one in this one and it must be refused for saving
      const filled = await connectDatabase({ ...servers[flavour]!, database: name });
      await filled.run('CREATE TABLE something (id INTEGER)');
      await filled.close?.();
      expect((await post('database/test', body(s))).json()).toEqual({ ok: true, empty: false });
      const refused = await post('database', body(s));
      expect(refused.statusCode).toBe(409);
      expect(refused.json().code).toBe('DATABASE_NOT_EMPTY');
      expect(existsSync(settingsFile())).toBe(false);
      const again = await connectDatabase({ ...servers[flavour]!, database: name });
      await again.run('DROP TABLE something');
      await again.close?.();
    }, 60_000);

    it('saves the choice in a file, never answers with the password, and restarts; the next start reads it', async () => {
      const s = { ...servers[flavour]!, database: name };
      const res = await post('database', body(s));
      expect(res.statusCode).toBe(202);
      expect(res.json()).toEqual({ restarting: true });
      expect(res.body).not.toContain(s.password);
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3000 });
      const saved = JSON.parse(readFileSync(settingsFile(), 'utf8'));
      expect(saved).toMatchObject({ DB_ENGINE: s.engine, DB_HOST: s.host, DB_NAME: name });
      // the next start: the environment has no DB_ENGINE, so the file is used; one that has DB_ENGINE wins over the file
      const env = { DATABASE_PATH: databasePath, JWT_SECRET: 'x'.repeat(40), NODE_ENV: 'test' };
      const config = loadConfig(env);
      expect(config.db).toMatchObject({ engine: s.engine, host: s.host, database: name });
      expect(loadConfig({ ...env, DB_ENGINE: 'sqlite' }).db.engine).toBe('sqlite');
      // and the settings page of the setup now says what is used, with no password
      const state = await app.inject({ method: 'GET', url: `${api}/setup/database`, remoteAddress: '127.0.0.1' });
      expect(state.body).not.toContain(s.password);
      rmSync(settingsFile(), { force: true });
    });
  });

  it('a damaged settings file stops the start with a message that names the file', () => {
    writeFileSync(settingsFile(), '{ not json');
    expect(() => loadConfig({ DATABASE_PATH: databasePath, JWT_SECRET: 'x'.repeat(40), NODE_ENV: 'test' })).toThrow(/database\.json/);
    rmSync(settingsFile(), { force: true });
  });

  it('once the server has an account the choice is closed for good', async () => {
    const made = await post('admin', { username: 'owner', name: 'Owner', password: 'a-long-first-password' });
    expect(made.statusCode).toBe(201);
    expect((await app.inject({ method: 'GET', url: `${api}/setup/database`, remoteAddress: '127.0.0.1' })).json()).toEqual({
      canChange: false,
    });
    const b = { engine: 'postgres', host: '127.0.0.1', port: 5432, user: 'u', password: 'p', name: 'd' };
    expect((await post('database/test', b)).statusCode).toBe(409);
    expect((await post('database', b)).statusCode).toBe(409);
    expect(existsSync(settingsFile())).toBe(false);
  });
});
