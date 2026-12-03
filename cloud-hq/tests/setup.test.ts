import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../../branch-server/core/src/open';
import { startHq, type Hq } from './helpers';

// First run of a new HQ (docs/23-first-run.md §7): the first admin is made once, from the HQ machine only, and then the door is shut for good.
let hq: Hq;
const api = '/api/v1';
const admin = { username: 'Owner', name: 'The Owner', password: 'a-long-first-password-1' };

beforeAll(async () => {
  hq = await startHq();
});
afterAll(() => hq.close());

const inject = (remoteAddress: string, body: Record<string, unknown> = admin, headers: Record<string, string> = {}) =>
  hq.app.inject({ method: 'POST', url: `${api}/setup/admin`, remoteAddress, payload: body, headers });
const read = <T>(sql: string): T[] => {
  const db = openDatabase(hq.databasePath, { readonly: true });
  const rows = db.prepare(sql).all() as T[];
  db.close();
  return rows;
};
const users = () =>
  read<{ username: string; role: string; active: number; must_reset_password: number; password_hash: string }>('SELECT * FROM hq_users');

describe('first run of HQ: the first admin (US-HQ-setup)', () => {
  it('a fresh HQ says it needs its first admin, and that this request is from the HQ machine', async () => {
    const res = await hq.http.get(`${api}/setup/state`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ needsSetup: true, fromThisMachine: true });
  });

  it('refuses a request from another machine and one that came through a proxy (the public address), and makes nothing', async () => {
    const other = await inject('203.0.113.7');
    expect(other.statusCode).toBe(403);
    expect(other.json().code).toBe('SETUP_FROM_HQ_MACHINE_ONLY');
    // a TLS proxy on the same machine makes every caller look local, and adds these headers: refused even from loopback
    expect((await inject('127.0.0.1', admin, { 'x-forwarded-for': '203.0.113.9' })).statusCode).toBe(403);
    expect((await inject('127.0.0.1', admin, { forwarded: 'for=203.0.113.9' })).statusCode).toBe(403);
    expect((await inject('127.0.0.1', admin, { 'x-real-ip': '203.0.113.9' })).statusCode).toBe(403);
    expect(users()).toEqual([]);
    const state = await hq.app.inject({ method: 'GET', url: `${api}/setup/state`, remoteAddress: '203.0.113.7' });
    expect(state.json()).toEqual({ needsSetup: true, fromThisMachine: false });
  });

  it('refuses bad input before anything is made: a short password, a bad name, a missing field', async () => {
    for (const body of [
      { ...admin, password: 'only-eleven' }, // 11 characters: HQ wants at least 12
      { ...admin, password: 'x'.repeat(201) },
      { ...admin, username: 'ab' },
      { ...admin, username: 'has space' },
      { ...admin, username: '-starts-with-dash' },
      { ...admin, name: '  ' },
      { username: 'owner', password: 'a-long-first-password-1' },
    ]) {
      const res = await hq.http.post(`${api}/setup/admin`).send(body);
      expect([400, 422], JSON.stringify(body)).toContain(res.status);
    }
    expect(users()).toEqual([]);
  });

  it('makes the admin once: it signs in, has to change nothing, and the password is stored only as a hash', async () => {
    const res = await hq.http.post(`${api}/setup/admin`).send(admin);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ username: 'owner', name: 'The Owner', role: 'admin' }); // the name is made lower case, like every HQ name
    expect(JSON.stringify(res.body)).not.toContain(admin.password);

    const rows = users();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ username: 'owner', role: 'admin', active: 1, must_reset_password: 0 });
    expect(rows[0]!.password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0]!.password_hash).not.toContain(admin.password);

    const login = await hq.http.post(`${api}/auth/login`).send({ username: 'owner', password: admin.password });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ role: 'admin', mustResetPassword: false });
  });

  it('is audited as the first run, with no secret in the audit log', async () => {
    const rows = read<{ action: string; actor: string | null; detail_json: string | null }>(
      `SELECT action, actor, detail_json FROM hq_audit WHERE action = 'user.create'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor).toBe('first-run');
    expect(JSON.parse(rows[0]!.detail_json!)).toEqual({ username: 'owner', role: 'admin' });
    expect(JSON.stringify(rows)).not.toContain(admin.password);
  });

  it('shuts the door for good: a second attempt is refused, even when the only account is switched off', async () => {
    const again = await hq.http.post(`${api}/setup/admin`).send({ ...admin, username: 'second' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_SET_UP');
    expect((await hq.http.get(`${api}/setup/state`)).body).toEqual({ needsSetup: false, fromThisMachine: true });

    const db = openDatabase(hq.databasePath);
    db.prepare('UPDATE hq_users SET active = 0').run();
    db.close();
    expect((await hq.http.post(`${api}/setup/admin`).send({ ...admin, username: 'third' })).status).toBe(409);
    expect(users().map((u) => u.username)).toEqual(['owner']);
  });
});

describe('first run of HQ: two callers at once make one admin', () => {
  it('lets exactly one of several simultaneous requests win', async () => {
    const race = await startHq();
    try {
      const results = await Promise.all(
        [1, 2, 3, 4].map((n) =>
          race.app.inject({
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
    }
  });
});
