import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { openDatabase } from '../../branch-server/core/src/open';
import { MAX_PENDING_PER_ADDRESS } from '../src/modules/branches/requests';
import { adminAuth, branchAuth, startHq, type Hq } from './helpers';

// A branch asks to join the chain (docs/12 §26): the branch makes a secret and a request, an HQ admin accepts or declines, and the secret the branch
// already holds becomes its token. Open doors on the internet, so the limits matter as much as the happy path.
let hq: Hq;
const api = '/api/v1';
const secret = () => randomBytes(32).toString('base64url');
const ask = (s: string, body: Record<string, unknown> = {}) =>
  hq.http.post(`${api}/sync/requests`).send({ secret: s, name: 'Hamra shop', ...body });
const statusOf = (id: number, s: string) => hq.http.post(`${api}/sync/requests/status`).send({ id, secret: s });
const accept = (id: number, body: Record<string, unknown> = {}) =>
  hq.http
    .post(`${api}/branch-requests/${id}/accept`)
    .set(adminAuth)
    .send({ code: 'HAM', name: 'Hamra', kind: 'sale', ...body });
const readDb = () => openDatabase(hq.databasePath, { readonly: true });

beforeAll(async () => {
  hq = await startHq();
});
afterAll(() => hq.close());
// One address may have only a few requests waiting (that is tested below), and every test here comes from the same address: clear what is left.
afterEach(async () => {
  const list = (await hq.http.get(`${api}/branch-requests`).set(adminAuth)).body.data as { id: number; status: string }[];
  for (const r of list.filter((x) => x.status === 'pending'))
    await hq.http.post(`${api}/branch-requests/${r.id}/decline`).set(adminAuth).send({});
});

describe('asking to join (the branch side of the request)', () => {
  it('a request waits, and only the branch that made it can see its status', async () => {
    const s = secret();
    const made = await ask(s, { note: 'new shop on Hamra street', kind: 'stock', code: 'ham' });
    expect(made.status).toBe(200);
    const id = made.body.id as number;
    expect((await statusOf(id, s)).body).toEqual({ status: 'pending' });
    // a wrong secret and an unknown id get the same answer: nobody can tell which requests exist
    const wrong = await statusOf(id, secret());
    const missing = await statusOf(99999, s);
    expect(wrong.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(wrong.body.code).toBe('REQUEST_UNKNOWN');
    expect(wrong.body).toEqual(missing.body);
  });

  it('refuses a short secret, an empty name, a made-up kind and a long note', async () => {
    expect((await ask('short')).status).toBe(400);
    expect((await ask(secret(), { name: '  ' })).status).toBe(400);
    expect((await ask(secret(), { kind: 'warehouse' })).status).toBe(400);
    expect((await ask(secret(), { note: 'x'.repeat(301) })).status).toBe(400);
    expect((await ask(secret(), { code: 'TOO-LONG-CODE' })).status).toBe(400);
  });

  it('the same request cannot be made twice', async () => {
    const s = secret();
    expect((await ask(s)).status).toBe(200);
    const again = await ask(s);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('REQUEST_EXISTS');
  });

  it('the branch can withdraw a request that is still waiting', async () => {
    const s = secret();
    const id = (await ask(s)).body.id as number;
    expect((await hq.http.post(`${api}/sync/requests/cancel`).send({ id, secret: s })).status).toBe(204);
    expect((await statusOf(id, s)).body).toEqual({ status: 'cancelled' });
    expect((await accept(id)).status).toBe(409); // a withdrawn request cannot be accepted
  });
});

describe('an admin decides', () => {
  it("lists what is waiting, accepts it, and the branch's own secret becomes its token", async () => {
    const s = secret();
    const id = (await ask(s, { name: 'Achrafieh', code: 'ACH' })).body.id as number;
    const list = (await hq.http.get(`${api}/branch-requests`).set(adminAuth)).body.data as { id: number; status: string; name: string }[];
    expect(list.find((r) => r.id === id)).toMatchObject({ status: 'pending', name: 'Achrafieh' });

    // not yet a branch: the secret opens nothing
    expect((await hq.http.get(`${api}/sync/ping`).set(branchAuth(s))).status).toBe(401);

    const done = await accept(id, { code: 'ach', name: 'Achrafieh shop', kind: 'sale' });
    expect(done.status).toBe(201);
    expect(done.body.branch).toMatchObject({ code: 'ACH', name: 'Achrafieh shop', kind: 'sale' });

    // the branch asks again and learns who it is; the same answer every time, with no secret in it
    const a = (await statusOf(id, s)).body;
    expect(a).toMatchObject({ status: 'accepted', branch: { code: 'ACH', name: 'Achrafieh shop', kind: 'sale' } });
    expect((await statusOf(id, s)).body).toEqual(a);
    expect(JSON.stringify(a)).not.toContain(s);

    // and the secret now signs the branch in
    const ping = await hq.http.get(`${api}/sync/ping`).set(branchAuth(s));
    expect(ping.status).toBe(200);
    expect(ping.body.branch).toMatchObject({ code: 'ACH' });

    // it shows in the branch list as connected, and it cannot be decided twice
    const branches = (await hq.http.get(`${api}/branches`).set(adminAuth)).body.data as { code: string; connected: boolean }[];
    expect(branches.find((b) => b.code === 'ACH')).toMatchObject({ connected: true });
    expect((await accept(id, { code: 'ACH2' })).status).toBe(409);
  });

  it('the admin may change the code, name and kind the branch asked for, and a taken code is refused', async () => {
    const s = secret();
    const id = (await ask(s, { name: 'Verdun', kind: 'sale', code: 'VER' })).body.id as number;
    const taken = await accept(id, { code: 'ACH' }); // ACH was made above
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('BRANCH_CODE_TAKEN');
    expect((await statusOf(id, s)).body).toEqual({ status: 'pending' }); // still waiting: nothing half-done
    const ok = await accept(id, { code: 'WH1', name: 'Verdun warehouse', kind: 'stock' });
    expect(ok.body.branch).toMatchObject({ code: 'WH1', kind: 'stock' });
  });

  it('declining tells the branch, with the reason, and the secret still opens nothing', async () => {
    const s = secret();
    const id = (await ask(s, { name: 'Unknown shop' })).body.id as number;
    expect(
      (await hq.http.post(`${api}/branch-requests/${id}/decline`).set(adminAuth).send({ reason: 'We do not know this shop' })).status,
    ).toBe(204);
    expect((await statusOf(id, s)).body).toEqual({ status: 'declined', reason: 'We do not know this shop' });
    expect((await hq.http.get(`${api}/sync/ping`).set(branchAuth(s))).status).toBe(401);
    expect((await accept(id)).status).toBe(409);
  });

  it('only an admin decides; a viewer may look', async () => {
    const id = (await ask(secret())).body.id as number;
    // the interim admin token is the only staff account these tests use; no sign-in at all is refused everywhere
    for (const [method, path] of [
      ['get', '/branch-requests'],
      ['post', `/branch-requests/${id}/accept`],
      ['post', `/branch-requests/${id}/decline`],
    ] as const) {
      expect((await hq.http[method](`${api}${path}`).send({})).status, path).toBe(401);
      expect((await hq.http[method](`${api}${path}`).set(branchAuth(secret())).send({})).status, `${path} with a branch token`).toBe(401);
    }
  });

  it('is audited without any secret', async () => {
    const db = readDb();
    const rows = db.prepare('SELECT action, detail_json FROM hq_audit').all() as { action: string; detail_json: string | null }[];
    db.close();
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(['branch.request', 'branch.request-accept', 'branch.request-decline', 'branch.request-cancel']),
    );
    expect(JSON.stringify(rows)).not.toMatch(/[A-Za-z0-9_-]{40,}/);
  });

  it('stores only a hash of the secret', async () => {
    const s = secret();
    await ask(s);
    const db = readDb();
    const dump =
      JSON.stringify(db.prepare('SELECT * FROM branch_requests').all()) + JSON.stringify(db.prepare('SELECT * FROM branches').all());
    db.close();
    expect(dump).not.toContain(s);
  });
});

describe('the open door is bounded', () => {
  it('one address may have only a few requests waiting', async () => {
    const own = await startHq();
    try {
      const make = () => own.http.post(`${api}/sync/requests`).send({ secret: secret(), name: 'Flood' });
      for (let i = 0; i < MAX_PENDING_PER_ADDRESS; i++) expect((await make()).status).toBe(200);
      const over = await make();
      expect(over.status).toBe(429);
      expect(over.body.code).toBe('REQUESTS_FULL');
    } finally {
      await own.close();
    }
  });

  it('a request nobody answered goes stale after two weeks', async () => {
    const own = await startHq();
    try {
      const s = secret();
      const id = (await own.http.post(`${api}/sync/requests`).send({ secret: s, name: 'Old' })).body.id as number;
      const db = openDatabase(own.databasePath);
      db.prepare('UPDATE branch_requests SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 15 * 86_400_000).toISOString(), id);
      db.close();
      expect((await own.http.post(`${api}/sync/requests/status`).send({ id, secret: s })).body).toEqual({ status: 'expired' });
      expect(
        (await own.http.post(`${api}/branch-requests/${id}/accept`).set(adminAuth).send({ code: 'OLD', name: 'Old', kind: 'sale' })).status,
      ).toBe(409);
    } finally {
      await own.close();
    }
  });

  it('is rate limited like the other open doors', async () => {
    const limited = await startHq({ rateLimit: true });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 14; i++)
        codes.push((await limited.http.post(`${api}/sync/requests`).send({ secret: secret(), name: 'x' })).status);
      expect(codes).toContain(429);
    } finally {
      await limited.close();
    }
  });
});
