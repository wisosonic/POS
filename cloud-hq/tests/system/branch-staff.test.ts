import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, startHq, type Hq } from '../helpers';
import { startCtx, type TestCtx } from '../../../branch-server/tests/helpers/app';
import { pullOnce } from '../../../branch-server/src/modules/sync/down';
import { getLink } from '../../../branch-server/src/modules/sync/service';
import { buildStatusReport, sendStatus } from '../../../branch-server/src/modules/sync/status';

// Managers and admins of the branches are made at HQ (US-HQ-staff, QUESTIONS #21 option C, docs/12 §36): HQ sends each branch only the accounts assigned to
// it, with the password hash and never a PIN; the branch keeps its own user ids; cashiers stay local; a manager can sign in with HQ away.
let hq: Hq;
let a: TestCtx;
let b: TestCtx;
let idA = 0;
let idB = 0;
let rima = 0;
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const opts = { sync: { intervalMs: 60, backoffMs: [60, 200] as [number, number], idleMs: 40 } };
const until = async (check: () => Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return check();
};
type Local = { id: number; role: string; active: number; hq_id: number | null; password_version: number; must_reset_password: number };
const local = (c: TestCtx, username: string) =>
  c.app.database.one<Local>('SELECT id, role, active, hq_id, password_version, must_reset_password FROM users WHERE username = ?', [
    username,
  ]);
const signIn = (c: TestCtx, username: string, password: string) => c.http.post(`${api}/auth/login`).send({ username, password });
const patchHq = (id: number, body: object) => hq.http.patch(`${api}/branch-staff/${id}`).set(adminAuth).send(body);

beforeAll(async () => {
  hq = await startHq();
  a = await startCtx(opts);
  b = await startCtx(opts);
  for (const [c, code] of [
    [a, 'A'],
    [b, 'B'],
  ] as const) {
    const enrol = (
      await hq.http
        .post(`${api}/branches`)
        .set(adminAuth)
        .send({ code, name: `Branch ${code}` })
    ).body.enrolCode as string;
    expect(
      (
        await c.http
          .post(`${api}/sync/connect`)
          .set(auth(await c.login('admin')))
          .send({ url: hq.url, code: enrol })
      ).status,
    ).toBe(200);
  }
  idA = (await hq.app.database.one<{ id: number }>("SELECT id FROM branches WHERE code = 'A'"))!.id;
  idB = (await hq.app.database.one<{ id: number }>("SELECT id FROM branches WHERE code = 'B'"))!.id;
});
afterAll(async () => {
  await a.close();
  await b.close();
  await hq.close();
});

describe('a manager made at HQ reaches only the branches assigned (US-HQ-staff)', () => {
  it('is created at HQ, never shows its hash, and signs in at the assigned branch with HQ away', async () => {
    const made = await hq.http
      .post(`${api}/branch-staff`)
      .set(adminAuth)
      .send({ username: 'Rima.K', name: 'Rima Khoury', role: 'manager', password: 'first-password-1', branchIds: [idA] });
    expect(made.status).toBe(201);
    rima = made.body.id;
    expect(made.body).toMatchObject({ username: 'rima.k', role: 'manager', branchIds: [idA], mustResetPassword: true, passwordVersion: 1 });
    expect(JSON.stringify(made.body)).not.toContain('argon2');
    expect(JSON.stringify((await hq.http.get(`${api}/branch-staff`).set(adminAuth)).body)).not.toContain('argon2');

    expect(await until(async () => !!(await local(a, 'rima.k')))).toBe(true);
    expect(await local(a, 'rima.k')).toMatchObject({ role: 'manager', active: 1, password_version: 1, must_reset_password: 1 });
    expect((await local(a, 'rima.k'))!.hq_id).toBe(rima);
    expect(await local(b, 'rima.k')).toBeUndefined(); // not assigned to B

    await hq.stop(); // HQ away: the branch has what it needs
    const login = await signIn(a, 'rima.k', 'first-password-1');
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ role: 'manager' });
    expect((await signIn(a, 'rima.k', 'wrong-password-123')).status).toBe(401);
    hq = await startHq({ databasePath: hq.databasePath, port: hq.port });
  });

  it('only an admin of HQ reads or changes them, and a bad password or name is refused', async () => {
    expect((await hq.http.get(`${api}/branch-staff`)).status).toBe(401);
    expect((await hq.http.post(`${api}/branch-staff`).send({})).status).toBe(401);
    const weak = await hq.http
      .post(`${api}/branch-staff`)
      .set(adminAuth)
      .send({ username: 'weak.one', name: 'W', role: 'manager', password: 'short', branchIds: [idA] });
    expect(weak.body.code).toBe('WEAK_PASSWORD');
    const dup = await hq.http
      .post(`${api}/branch-staff`)
      .set(adminAuth)
      .send({ username: 'RIMA.k', name: 'Again', role: 'manager', password: 'another-password-1', branchIds: [idA] });
    expect(dup.body.code).toBe('DUPLICATE_USERNAME');
    const none = await hq.http
      .post(`${api}/branch-staff`)
      .set(adminAuth)
      .send({ username: 'nobody.x', name: 'N', role: 'manager', password: 'another-password-1', branchIds: [] });
    expect(none.body.code).toBe('NO_BRANCH');
  });

  it('at a connected branch managers are not made locally, an HQ account is not edited locally, cashiers still are', async () => {
    const admin = auth(await a.login('admin'));
    const manager = await a.http
      .post(`${api}/users`)
      .set(admin)
      .send({ username: 'local.mgr', name: 'L', role: 'manager', password: 'password-12345' });
    expect(manager.status).toBe(409);
    expect(manager.body.code).toBe('HQ_OWNS_MANAGERS');
    const cashier = await a.http
      .post(`${api}/users`)
      .set(admin)
      .send({ username: 'local.cash', name: 'C', role: 'cashier', password: 'password-12345' });
    expect(cashier.status).toBe(201);
    expect((await a.http.patch(`${api}/users/${cashier.body.id}`).set(admin).send({ role: 'manager' })).body.code).toBe('HQ_OWNS_MANAGERS');
    const managed = (await local(a, 'rima.k'))!;
    expect((await a.http.patch(`${api}/users/${managed.id}`).set(admin).send({ name: 'Hacked' })).body.code).toBe('HQ_OWNS_ACCOUNT');
    expect((await a.http.delete(`${api}/users/${managed.id}`).set(admin)).body.code).toBe('HQ_OWNS_ACCOUNT');
    const listed = (await a.http.get(`${api}/users`).set(admin)).body.data as { username: string; managedByHq: boolean }[];
    expect(listed.find((u) => u.username === 'rima.k')?.managedByHq).toBe(true);
    expect(listed.find((u) => u.username === 'local.cash')?.managedByHq).toBe(false);
  });

  it('a manager who changes their own password keeps it until HQ resets it, and an HQ reset replaces it everywhere', async () => {
    const session = (await signIn(a, 'rima.k', 'first-password-1')).body.accessToken as string;
    const changed = await a.http
      .post(`${api}/auth/change-password`)
      .set(auth(session))
      .send({ currentPassword: 'first-password-1', newPassword: 'my-own-password-2' });
    expect(changed.status).toBe(200);
    expect((await signIn(a, 'rima.k', 'my-own-password-2')).status).toBe(200);
    // HQ changes something else (the name): the branch keeps the manager's own password.
    expect((await patchHq(rima, { name: 'Rima K.' })).status).toBe(200);
    expect(
      await until(
        async () => (await a.app.database.one<{ name: string }>("SELECT name FROM users WHERE username = 'rima.k'"))?.name === 'Rima K.',
      ),
    ).toBe(true);
    expect((await signIn(a, 'rima.k', 'my-own-password-2')).status).toBe(200);
    // HQ resets the password: the version goes up and the branch takes the new hash.
    expect(
      (await hq.http.post(`${api}/branch-staff/${rima}/password`).set(adminAuth).send({ password: 'reset-by-hq-pass-3' })).status,
    ).toBe(200);
    expect(await until(async () => (await local(a, 'rima.k'))?.password_version === 2)).toBe(true);
    expect((await signIn(a, 'rima.k', 'my-own-password-2')).status).toBe(401);
    expect((await signIn(a, 'rima.k', 'reset-by-hq-pass-3')).status).toBe(200);
    expect((await local(a, 'rima.k'))!.must_reset_password).toBe(1);
  });

  it('assigning another branch sends it there; taking a branch off switches the account off there only', async () => {
    expect((await patchHq(rima, { branchIds: [idA, idB] })).status).toBe(200);
    expect(await until(async () => !!(await local(b, 'rima.k')))).toBe(true);
    expect((await signIn(b, 'rima.k', 'reset-by-hq-pass-3')).status).toBe(200);
    expect((await patchHq(rima, { branchIds: [idB] })).status).toBe(200);
    expect(await until(async () => (await local(a, 'rima.k'))?.active === 0)).toBe(true);
    expect((await signIn(a, 'rima.k', 'reset-by-hq-pass-3')).status).toBe(401);
    expect((await local(a, 'rima.k'))!.id).toBeGreaterThan(0); // the row stays: sales point at it
    expect((await local(b, 'rima.k'))!.active).toBe(1);
    expect((await signIn(b, 'rima.k', 'reset-by-hq-pass-3')).status).toBe(200);
  });

  it('switching an account off at HQ ends its sessions at the branch', async () => {
    const session = (await signIn(b, 'rima.k', 'reset-by-hq-pass-3')).body.accessToken as string;
    expect((await b.http.get(`${api}/me`).set(auth(session))).status).toBe(200);
    expect((await patchHq(rima, { active: false })).status).toBe(200);
    expect(await until(async () => (await local(b, 'rima.k'))?.active === 0)).toBe(true);
    expect((await signIn(b, 'rima.k', 'reset-by-hq-pass-3')).status).toBe(401);
    const open = await b.app.database.one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = (SELECT id FROM users WHERE username = 'rima.k') AND revoked_at IS NULL",
    );
    expect(open!.n).toBe(0);
  });

  it('a name already used by an account made at the branch is not taken over, and the clash is written down', async () => {
    const admin = auth(await a.login('admin'));
    expect(
      (
        await a.http
          .post(`${api}/users`)
          .set(admin)
          .send({ username: 'dina', name: 'Local Dina', role: 'cashier', password: 'password-12345' })
      ).status,
    ).toBe(201);
    const made = await hq.http
      .post(`${api}/branch-staff`)
      .set(adminAuth)
      .send({ username: 'dina', name: 'HQ Dina', role: 'manager', password: 'dina-hq-password-1', branchIds: [idA] });
    expect(made.status).toBe(201);
    expect(
      await until(async () => {
        const n = await a.app.database.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'staff.name-taken'");
        return n!.n > 0;
      }),
    ).toBe(true);
    expect(await local(a, 'dina')).toMatchObject({ role: 'cashier', hq_id: null }); // still the local cashier
    expect((await signIn(a, 'dina', 'password-12345')).status).toBe(200);
    expect((await signIn(a, 'dina', 'dina-hq-password-1')).status).toBe(401);

    // the branch tells HQ (names only), and HQ shows a problem on that branch
    const link = (await getLink(a.app.database))!;
    const deps = { db: a.app.database, watch: a.app.tillWatch, backups: a.app.backups, startedAt: Date.now() };
    const report = await buildStatusReport(deps);
    expect(report.staffClashes).toEqual(['dina']);
    expect(JSON.stringify(report)).not.toContain('argon2');
    expect(await sendStatus(link, report)).toEqual({ sent: true });
    const health = async () =>
      (
        (await hq.http.get(`${api}/monitoring/branches`).set(adminAuth)).body.branches as {
          id: number;
          problems: string[];
          staffClashes: string[];
        }[]
      ).find((x) => x.id === idA)!;
    expect(await health()).toMatchObject({ staffClashes: ['dina'] });
    expect((await health()).problems).toContain('STAFF_NAME_TAKEN');

    // the person at the branch renames the local account, HQ sends its account again: the problem goes
    await a.app.database.run("UPDATE users SET username = 'dina.local' WHERE username = 'dina' AND hq_id IS NULL");
    expect((await patchHq(made.body.id, { name: 'HQ Dina B' })).status).toBe(200);
    expect(await until(async () => !!(await local(a, 'dina')))).toBe(true);
    expect((await local(a, 'dina'))!.hq_id).toBe(made.body.id);
    expect((await buildStatusReport(deps)).staffClashes).toEqual([]);
    expect(await sendStatus(link, await buildStatusReport(deps))).toEqual({ sent: true });
    expect((await health()).problems).not.toContain('STAFF_NAME_TAKEN');
  });

  it('an account already switched off for this branch is not created here at all, but one that exists is switched off', async () => {
    const link = (await getLink(a.app.database))!;
    const before = (await a.app.database.one<{ down_cursor: number }>('SELECT down_cursor FROM sync_control WHERE id = 1'))!.down_cursor;
    const row = (active: number) => ({
      id: 888_001,
      username: 'late.ghost',
      name: 'Late Ghost',
      role: 'manager',
      password_hash: '$argon2id$v=19$m=1024,t=1,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGg',
      password_version: 1,
      must_reset_password: 1,
      active,
      created_at: '2026-12-05T00:00:00.000Z',
    });
    const page = (seq: number, active: number) =>
      (async () =>
        new Response(JSON.stringify({ changes: [{ seq, tbl: 'users', pk: 888_001, op: 'u', row: row(active) }], next: seq, more: false }), {
          status: 200,
        })) as unknown as typeof fetch;
    // switched off before it ever arrived: no row
    expect(await pullOnce(a.app.database, link, { fetchImpl: page(before + 1, 0) })).toMatchObject({ applied: 1 });
    expect(await local(a, 'late.ghost')).toBeUndefined();
    // the same account arriving active is created, and a later switch-off closes it
    await a.app.database.run('UPDATE sync_control SET down_cursor = ? WHERE id = 1', [before]);
    await pullOnce(a.app.database, link, { fetchImpl: page(before + 1, 1) });
    expect(await local(a, 'late.ghost')).toMatchObject({ active: 1, hq_id: 888_001 });
    await a.app.database.run('UPDATE sync_control SET down_cursor = ? WHERE id = 1', [before]);
    await pullOnce(a.app.database, link, { fetchImpl: page(before + 1, 0) });
    expect(await local(a, 'late.ghost')).toMatchObject({ active: 0 });
    await a.app.database.run('UPDATE sync_control SET down_cursor = ? WHERE id = 1', [before]); // leave the live loop where it was
  });

  it('the log of what HQ sent never holds a password or its hash', async () => {
    const rows = await a.app.database.all('SELECT * FROM audit_log');
    const text = JSON.stringify(rows);
    expect(text).not.toContain('argon2');
    expect(text).not.toContain('reset-by-hq-pass-3');
    const audit = JSON.stringify(await hq.app.database.all('SELECT * FROM hq_audit'));
    expect(audit).not.toContain('argon2');
    expect(audit).not.toContain('first-password-1');
  });
});
