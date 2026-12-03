import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { openDatabase } from '../../../branch-server/core/src/open';
import { adminAuth, startHq, type Hq } from '../helpers';
import { startCtx, type TestCtx } from '../../../branch-server/tests/helpers/app';

// A branch asks to join the chain from its setup wizard, and an HQ admin accepts (docs/12 §26). A real branch server and a real HQ over HTTP:
// the request, the wait (the branch is NOT active: no tills), the answer, and the branch connecting by itself with the secret it made.
let hq: Hq;
let c: TestCtx;
let admin: string;
let cashier: string;
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const until = async (check: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return check();
};
const status = async () => (await c.http.get(`${api}/sync/status`).set(auth(admin))).body;
const view = async () => (await c.http.get(`${api}/sync/request`).set(auth(admin))).body;
const ask = (body: Record<string, unknown> = {}) =>
  c.http
    .post(`${api}/sync/request`)
    .set(auth(admin))
    .send({ url: hq.url, name: 'Hamra shop', kind: 'sale', ...body });
const addTill = () =>
  c.http
    .post(`${api}/terminals`)
    .set(auth(admin))
    .send({ name: `Till ${Math.random().toString(36).slice(2, 7)}` });
const hqRequests = async () =>
  (await hq.http.get(`${api}/branch-requests`).set(adminAuth)).body.data as { id: number; status: string; name: string }[];
const accept = (id: number, body: Record<string, unknown> = {}) =>
  hq.http
    .post(`${api}/branch-requests/${id}/accept`)
    .set(adminAuth)
    .send({ code: 'HAM', name: 'Hamra', kind: 'sale', ...body });

beforeAll(async () => {
  hq = await startHq();
  c = await startCtx({
    sync: { intervalMs: 60, backoffMs: [60, 200] as [number, number], refusedRetryMs: 150, idleMs: 40, requestEveryMs: 60 },
  });
  admin = await c.login('admin');
  cashier = await c.login('cashier');
});
afterEach(async () => {
  await c.http.post(`${api}/sync/request/cancel`).set(auth(admin));
  await c.http.post(`${api}/sync/disconnect`).set(auth(admin));
  expect(await until(async () => (await status()).state === 'unlinked')).toBe(true);
  for (const r of (await hqRequests()).filter((x) => x.status === 'pending'))
    await hq.http.post(`${api}/branch-requests/${r.id}/decline`).set(adminAuth).send({});
});
afterAll(async () => {
  await c.close();
  await hq.close();
});

describe('the setup wizard: ask, wait, be accepted', () => {
  it('a shop that never asks is not held back: tills can be added', async () => {
    expect(await view()).toEqual({ state: 'none' });
    expect((await addTill()).status).toBe(201);
  });

  it('only an admin may ask, look, check or cancel', async () => {
    for (const [method, path] of [
      ['get', '/sync/request'],
      ['post', '/sync/request'],
      ['post', '/sync/request/check'],
      ['post', '/sync/request/cancel'],
    ] as const) {
      expect((await c.http[method](`${api}${path}`).send({})).status, `${path} anonymous`).toBe(401);
      expect((await c.http[method](`${api}${path}`).set(auth(cashier)).send({})).status, `${path} cashier`).toBe(403);
    }
  });

  it('refuses an address that is not one, and HQ that cannot be reached, and writes nothing', async () => {
    expect((await ask({ url: 'not an address' })).status).toBe(400);
    expect((await ask({ url: 'http://127.0.0.1:9' })).status).toBe(502); // nothing listens there
    expect((await ask({ name: ' ' })).status).toBe(400);
    expect(await view()).toEqual({ state: 'none' });
  });

  it('a branch waiting for HQ is not active: no tills can be added or enrolled', async () => {
    const made = await ask({ name: 'Hamra shop', code: 'ham', note: 'second floor' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      state: 'pending',
      name: 'Hamra shop',
      kind: 'sale',
      codeWanted: 'HAM',
      note: 'second floor',
      hqUrl: hq.url,
    });
    expect(JSON.stringify(made.body)).not.toMatch(/secret/i);

    const blocked = await addTill();
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('BRANCH_NOT_ACTIVE');
    expect((await c.http.post(`${api}/terminals/enrol`).set(auth(admin)).send({ code: 'AAAAA-BBBBB' })).body.code).toBe(
      'BRANCH_NOT_ACTIVE',
    );
    expect((await c.http.post(`${api}/terminals/1/enrol-code`).set(auth(admin)).send({})).body.code).toBe('BRANCH_NOT_ACTIVE');

    // HQ has it, waiting, and asking twice is refused
    expect((await hqRequests()).find((r) => r.name === 'Hamra shop')).toMatchObject({ status: 'pending' });
    expect((await ask()).body.code).toBe('REQUEST_EXISTS');
  });

  it('HQ accepts: the branch connects by itself, becomes active, and can add tills', async () => {
    await ask({ name: 'Achrafieh', code: 'ACH' });
    const req = (await hqRequests()).find((r) => r.name === 'Achrafieh')!;
    expect(req.status).toBe('pending');

    const done = await accept(req.id, { code: 'ACH', name: 'Achrafieh shop', kind: 'sale' });
    expect(done.status).toBe(201);

    // nobody does anything at the branch: its loop notices, connects with its own secret and starts talking
    expect(await until(async () => (await status()).linked === true && (await status()).state === 'online')).toBe(true);
    const s = await status();
    expect(s.branch).toMatchObject({ code: 'ACH', name: 'Achrafieh shop' }); // the branch now carries the name HQ's admin confirmed
    expect(await view()).toEqual({ state: 'none' }); // no request is waiting any more
    expect((await addTill()).status).toBe(201);

    // HQ sees it connected and hearing from it
    const branches = (await hq.http.get(`${api}/branches`).set(adminAuth)).body.data as { code: string; connected: boolean }[];
    expect(branches.find((b) => b.code === 'ACH')).toMatchObject({ connected: true });
  });

  it('HQ declines: the branch is told why, stays not active, and cancelling puts it back on its own', async () => {
    await ask({ name: 'Unknown shop' });
    const req = (await hqRequests()).find((r) => r.name === 'Unknown shop')!;
    expect(
      (await hq.http.post(`${api}/branch-requests/${req.id}/decline`).set(adminAuth).send({ reason: 'We do not know this shop' })).status,
    ).toBe(204);
    expect(await until(async () => (await view()).state === 'declined')).toBe(true);
    expect(await view()).toMatchObject({ state: 'declined', declineReason: 'We do not know this shop' });
    expect((await addTill()).body.code).toBe('BRANCH_NOT_ACTIVE'); // declined is not active either

    expect((await c.http.post(`${api}/sync/request/cancel`).set(auth(admin))).status).toBe(204);
    expect(await view()).toEqual({ state: 'none' });
    expect((await addTill()).status).toBe(201); // back on its own
    expect((await status()).linked).toBe(false);
  });

  it('withdrawing a waiting request tells HQ', async () => {
    await ask({ name: 'Changed my mind' });
    const req = (await hqRequests()).find((r) => r.name === 'Changed my mind')!;
    expect((await c.http.post(`${api}/sync/request/cancel`).set(auth(admin))).status).toBe(204);
    expect((await hqRequests()).find((r) => r.id === req.id)).toMatchObject({ status: 'cancelled' });
    expect((await accept(req.id)).status).toBe(409);
  });

  it('connecting with a one-time code instead ends the waiting request', async () => {
    await ask({ name: 'Impatient shop' });
    const code = (await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'IMP', name: 'Impatient' })).body.enrolCode as string;
    expect((await c.http.post(`${api}/sync/connect`).set(auth(admin)).send({ url: hq.url, code })).status).toBe(200);
    expect(await view()).toEqual({ state: 'none' });
    expect((await addTill()).status).toBe(201);
  });

  it('keeps the secret out of every answer and out of the audit log', async () => {
    await ask({ name: 'Secret shop' });
    const db = openDatabase(c.databasePath, { readonly: true });
    const row = db.prepare('SELECT secret FROM hq_request WHERE id = 1').get() as { secret: string };
    const audit = JSON.stringify(db.prepare('SELECT action, before_json, after_json FROM audit_log').all());
    db.close();
    expect(row.secret.length).toBeGreaterThanOrEqual(32);
    expect(audit).not.toContain(row.secret);
    expect(JSON.stringify(await view())).not.toContain(row.secret);
    expect(JSON.stringify(await status())).not.toContain(row.secret);
    const hqDb = openDatabase(hq.databasePath, { readonly: true });
    expect(JSON.stringify(hqDb.prepare('SELECT * FROM branch_requests').all())).not.toContain(row.secret); // HQ keeps only a hash
    hqDb.close();
  });

  it('a branch that has already sold cannot ask to be a warehouse', async () => {
    const db = openDatabase(c.databasePath);
    db.prepare(`INSERT INTO register_sessions (terminal_id, opened_by) VALUES ('T1', 1)`).run();
    db.close();
    const res = await ask({ kind: 'stock' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('BRANCH_HAS_SALES');
    expect(await view()).toEqual({ state: 'none' });
  });
});
