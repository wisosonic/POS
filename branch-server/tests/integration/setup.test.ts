import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { migrate } from '../../src/db/migrate';
import { openDatabase } from '../../src/db/open';
import { seedReference } from '../../src/db/seed';
import { startCtx, type TestCtx } from '../helpers/app';

// First run of a new branch server (docs/23-first-run.md): the first admin is made once, from the server PC only, and then the door is shut for good.
const api = '/api/v1';
let dir: string;
let app: FastifyInstance;
let http: ReturnType<typeof request>;
let databasePath: string;
const admin = { username: 'owner', name: 'Shop Owner', password: 'a-long-first-password' };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pos-first-run-'));
  databasePath = join(dir, 'pos.db');
  migrate(databasePath);
  seedReference(databasePath); // a fresh server: reference data, and NO accounts
  app = await buildApp({ databasePath, logger: false, reports: { worker: false }, sync: { enabled: false, catalogGate: false } });
  await app.ready();
  await app.listen({ host: '127.0.0.1', port: 0 });
  http = request(app.server);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const inject = (remoteAddress: string, body: Record<string, unknown> = admin, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: `${api}/setup/admin`, remoteAddress, payload: body, headers });
const users = () => {
  const db = openDatabase(databasePath, { readonly: true });
  const rows = db.prepare('SELECT username, role, active, password_hash FROM users').all() as {
    username: string;
    role: string;
    active: number;
    password_hash: string;
  }[];
  db.close();
  return rows;
};

describe('first run: the first admin (US-setup)', () => {
  it('a fresh server says it needs setup, and that this request is from the server PC', async () => {
    const res = await http.get(`${api}/setup/state`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ needsSetup: true, fromThisPc: true });
  });

  it('refuses a request from another PC, one that came through something else, and says why', async () => {
    const other = await inject('192.168.1.50');
    expect(other.statusCode).toBe(403);
    expect(other.json().code).toBe('SETUP_FROM_SERVER_ONLY');
    // a proxy or tunnel on the PC makes every caller look local: a forwarded address is refused even from loopback
    const viaProxy = await inject('127.0.0.1', admin, { 'x-forwarded-for': '203.0.113.9' });
    expect(viaProxy.statusCode).toBe(403);
    expect((await inject('127.0.0.1', admin, { forwarded: 'for=203.0.113.9' })).statusCode).toBe(403);
    expect(users()).toEqual([]); // nothing was made
    const state = await app.inject({ method: 'GET', url: `${api}/setup/state`, remoteAddress: '192.168.1.50' });
    expect(state.json()).toEqual({ needsSetup: true, fromThisPc: false });
  });

  it('refuses bad input before anything is made: a short password, a bad name, a missing field', async () => {
    for (const body of [
      { ...admin, password: 'short' },
      { ...admin, username: 'ab' },
      { ...admin, username: 'has space' },
      { ...admin, name: '  ' },
      { username: 'owner', password: 'a-long-first-password' },
    ]) {
      const res = await http.post(`${api}/setup/admin`).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(users()).toEqual([]);
  });

  it('makes the admin once: it signs in, and the password is stored only as a hash', async () => {
    const res = await http.post(`${api}/setup/admin`).send(admin);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ username: 'owner', name: 'Shop Owner', role: 'admin' });
    expect(JSON.stringify(res.body)).not.toContain(admin.password);

    const rows = users();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ username: 'owner', role: 'admin', active: 1 });
    expect(rows[0]!.password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0]!.password_hash).not.toContain(admin.password);

    const login = await http.post(`${api}/auth/login`).send({ username: admin.username, password: admin.password });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ role: 'admin' });
  });

  it('is audited as the first-run admin, with no secret in the audit log', async () => {
    const db = openDatabase(databasePath, { readonly: true });
    const rows = db.prepare(`SELECT action, after_json FROM audit_log WHERE action = 'user.create'`).all() as {
      action: string;
      after_json: string;
    }[];
    db.close();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.after_json)).toMatchObject({ username: 'owner', role: 'admin', via: 'first-run' });
    expect(rows[0]!.after_json).not.toContain(admin.password);
  });

  it('shuts the door for good: a second attempt, from anywhere, is refused', async () => {
    const again = await http.post(`${api}/setup/admin`).send({ ...admin, username: 'second' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_SET_UP');
    expect(users().map((u) => u.username)).toEqual(['owner']);
    expect((await http.get(`${api}/setup/state`)).body).toEqual({ needsSetup: false, fromThisPc: true });
  });

  it('even a deactivated account closes the door: only the command line can make an admin on a server with accounts', async () => {
    const db = openDatabase(databasePath);
    db.prepare('UPDATE users SET active = 0').run();
    db.close();
    expect((await http.post(`${api}/setup/admin`).send({ ...admin, username: 'third' })).status).toBe(409);
    expect(users().map((u) => u.username)).toEqual(['owner']);
  });
});

describe('first run: two callers at once make one admin', () => {
  it('lets exactly one of several simultaneous requests win', async () => {
    const own = mkdtempSync(join(tmpdir(), 'pos-first-run-race-'));
    const path = join(own, 'pos.db');
    migrate(path);
    seedReference(path);
    const race = await buildApp({
      databasePath: path,
      logger: false,
      reports: { worker: false },
      sync: { enabled: false, catalogGate: false },
    });
    await race.ready();
    try {
      const results = await Promise.all(
        [1, 2, 3, 4].map((n) =>
          race.inject({
            method: 'POST',
            url: `${api}/setup/admin`,
            remoteAddress: '127.0.0.1',
            payload: { ...admin, username: `owner${n}` },
          }),
        ),
      );
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    } finally {
      await race.close();
      rmSync(own, { recursive: true, force: true });
    }
  });
});

describe('first run: what the installer needs to know about the network', () => {
  let c: TestCtx;
  beforeAll(async () => {
    c = await startCtx();
  });
  afterAll(() => c.close());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  it('is for an admin only', async () => {
    expect((await c.http.get(`${api}/setup/network`)).status).toBe(401);
    expect((await c.http.get(`${api}/setup/network`).set(auth(await c.login('cashier')))).status).toBe(403);
    expect((await c.http.get(`${api}/setup/network`).set(auth(await c.login('manager')))).status).toBe(403);
  });

  it('says whether other PCs can reach the server, and gives the address to type on them', async () => {
    const res = await c.http.get(`${api}/setup/network`).set(auth(await c.login('admin')));
    expect(res.status).toBe(200);
    // the test server runs with the defaults: it answers only its own PC
    expect(res.body).toMatchObject({ port: 3000, listening: '127.0.0.1', answersOtherPcs: false, https: false });
    expect(Array.isArray(res.body.addresses)).toBe(true);
    for (const a of res.body.addresses as { address: string; url: string; allowed: boolean }[]) {
      expect(a.address).toMatch(/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/); // a private network address, never a public one
      expect(a.url).toBe(`http://${a.address}:3000`);
      expect(a.allowed).toBe(false); // not in ALLOWED_HOSTS yet
    }
    expect(JSON.stringify(res.body)).not.toMatch(/secret|token|password/i);
  });
});
