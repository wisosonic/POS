import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCtx, type TestCtx } from '../helpers/app';

// While this branch's history is being restored from HQ (or HQ does not recognise this server) it records NOTHING (docs/24 §3, point 7): a sale made now would
// take an id HQ already holds. The gate is an ALLOW-list: only the listed routes stay open, so a route added later is refused until someone decides otherwise.
let c: TestCtx;
let admin: string;
let cashier: string;
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const setState = (state: string | null) => c.app.database.run('UPDATE sync_control SET restore_state = ? WHERE id = 1', [state]);

beforeAll(async () => {
  c = await startCtx();
  admin = await c.login('admin');
  cashier = await c.login('cashier');
});
afterAll(() => c.close());

describe('the server records nothing while it is being restored (US-restore-gate)', () => {
  it('works as always when nothing is wrong', async () => {
    await setState(null);
    expect((await c.http.post(`${api}/sales`).set(auth(cashier)).set('Idempotency-Key', crypto.randomUUID()).send({})).status).not.toBe(
      409,
    );
    expect((await c.http.get(`${api}/settings/public`).set(auth(cashier))).body.restoring).toBe(false);
  });

  for (const state of ['blocked', 'pending', 'running', 'failed']) {
    it(`refuses everything that records something while the state is "${state}", and says why`, async () => {
      await setState(state);
      for (const [method, path] of [
        ['post', '/sales'],
        ['post', '/returns'],
        ['post', '/registers/open'],
        ['post', '/customers/1/payments'],
        ['post', '/expenses'],
        ['post', '/purchases'],
        ['post', '/services'],
        ['post', '/stock/adjustments'],
        ['post', '/wallets/counts'],
        ['patch', '/products/1'],
        ['delete', '/sales/1'],
      ] as const) {
        const res = await c.http[method](`${api}${path}`).set(auth(admin)).send({});
        expect([res.status, res.body.code], `${method} ${path}`).toEqual([409, 'RESTORE_IN_PROGRESS']);
      }
      const why = (await c.http.post(`${api}/sales`).set(auth(cashier)).send({})).body.detail as string;
      expect(why).toMatch(state === 'blocked' ? /does not recognise this server/ : state === 'failed' ? /failed/ : /being restored/);
      expect((await c.http.get(`${api}/settings/public`).set(auth(cashier))).body.restoring).toBe(true);
    });
  }

  it('keeps open what the admin needs to look at it and put it right: sign-in, settings, users, tills, the link to HQ, backups; and every read', async () => {
    await setState('running');
    expect((await c.http.post(`${api}/auth/login`).send({ username: 'nobody', password: 'wrong-wrong' })).status).toBe(401); // reached the sign-in, not refused
    expect((await c.http.patch(`${api}/settings`).set(auth(admin)).send({ phone: '01 555 555' })).status).toBe(200);
    expect(
      (
        await c.http
          .post(`${api}/users`)
          .set(auth(admin))
          .send({ username: 'extra', name: 'Extra', role: 'cashier', password: 'extra-password-1' })
      ).status,
    ).toBe(201);
    expect((await c.http.post(`${api}/terminals`).set(auth(admin)).send({ name: 'Till 9' })).status).toBe(201);
    expect((await c.http.get(`${api}/sync/status`).set(auth(admin))).status).toBe(200);
    expect((await c.http.post(`${api}/sync/disconnect`).set(auth(admin))).status).toBe(200);
    expect((await c.http.get(`${api}/products?limit=3`).set(auth(cashier))).status).toBe(200); // reading is never refused
    expect((await c.http.get(`${api}/sales?limit=3`).set(auth(cashier))).status).toBe(200);
    expect((await c.http.get(`${api}/reports/dashboard`).set(auth(admin))).status).toBeLessThan(500);
  });

  it('lifts as soon as the state is cleared', async () => {
    await setState(null);
    expect((await c.http.post(`${api}/registers/open`).set(auth(cashier)).send({})).status).not.toBe(409);
  });
});
