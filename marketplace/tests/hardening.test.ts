import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, bearer, signUp, startMarket, type Market } from './helpers';
import { leadingZeroBits, solve, type Challenge } from '../src/modules/security/pow';
import { createHash } from 'node:crypto';

// The public door of the online shop, hardened (docs/22 §11, P9d): a sign-up puzzle instead of a CAPTCHA (no outside service), a password change, sign-ins
// that cannot pile up, strict transport and a limit on every address.

describe('the sign-up puzzle', () => {
  let m: Market;
  beforeAll(async () => {
    m = await startMarket({ powBits: 8 });
  });
  afterAll(async () => {
    await m.close();
  });
  const challenge = async () => (await m.http.get(`${api}/auth/challenge`)).body.challenge as Challenge;
  const signup = (phone: string, challengeBody?: unknown) =>
    m.http.post(`${api}/auth/signup`).send({ name: 'Puzzle Person', phone, password: 'correct horse battery', challenge: challengeBody });

  it('is handed out with its difficulty, and says when it is switched off', async () => {
    const c = (await m.http.get(`${api}/auth/challenge`)).body;
    expect(c.enabled).toBe(true);
    expect(c.challenge).toMatchObject({ bits: 8 });
    expect(c.challenge.id).toMatch(/^[0-9a-f]{24}$/);
    const off = await startMarket({ pull: false });
    try {
      expect((await off.http.get(`${api}/auth/challenge`)).body).toEqual({ enabled: false, challenge: null });
    } finally {
      await off.close();
    }
  });

  it('a sign-up without a solution, or with a wrong one, is refused; a solved one works', async () => {
    expect((await signup('03 200 001')).body.code).toBe('CHALLENGE_FAILED');
    const c = await challenge();
    expect(
      (await signup('03 200 001', { ...c, counter: 0 })).status === 422 ||
        leadingZeroBits(createHash('sha256').update(`${c.id}.0`).digest()) >= c.bits,
    ).toBe(true);
    const wrong = { ...c, counter: 1234567 };
    if (leadingZeroBits(createHash('sha256').update(`${c.id}.${wrong.counter}`).digest()) < c.bits)
      expect((await signup('03 200 001', wrong)).body.code).toBe('CHALLENGE_FAILED');
    const ok = await signup('03 200 001', solve(await challenge()));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('a puzzle works once, cannot be forged or edited, and cannot be used after it expires', async () => {
    const solved = solve(await challenge());
    expect((await signup('03 200 002', solved)).status).toBe(201);
    expect((await signup('03 200 003', solved)).body.code).toBe('CHALLENGE_FAILED'); // used
    const fresh = solve(await challenge());
    expect((await signup('03 200 004', { ...fresh, signature: '0'.repeat(64) })).body.code).toBe('CHALLENGE_FAILED'); // forged
    expect((await signup('03 200 004', { ...fresh, bits: 1 })).body.code).toBe('CHALLENGE_FAILED'); // an easier puzzle than the shop asked for
    expect((await signup('03 200 004', { ...fresh, id: 'f'.repeat(24) })).body.code).toBe('CHALLENGE_FAILED'); // someone else's id
    const old = { id: 'a'.repeat(24), expires: Date.now() - 1000, bits: 8, signature: 'b'.repeat(64) };
    expect((await signup('03 200 004', { ...old, counter: 1 })).body.code).toBe('CHALLENGE_FAILED');
    expect((await signup('03 200 004', fresh)).status).toBe(201); // the untouched one still works
  });

  it('asks nothing about the customer and sends nothing anywhere', async () => {
    const c = JSON.stringify((await m.http.get(`${api}/auth/challenge`)).body);
    expect(c).not.toMatch(/phone|name|password|http/i);
  });
});

describe('a customer’s password and sign-ins', () => {
  let m: Market;
  beforeAll(async () => {
    m = await startMarket();
  });
  afterAll(async () => {
    await m.close();
  });

  it('is changed with the current one; every other sign-in ends, this one stays, and a lock is lifted', async () => {
    const a = await signUp(m);
    const other = (await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'correct horse battery' })).body.token as string;
    expect(
      (
        await m.http
          .post(`${api}/me/password`)
          .set(bearer(a.token))
          .send({ current: 'wrong wrong wrong', password: 'a brand new password' })
      ).status,
    ).toBe(401);
    expect(
      (await m.http.post(`${api}/me/password`).set(bearer(a.token)).send({ current: 'correct horse battery', password: 'short' })).status,
    ).toBe(400);
    expect(
      (
        await m.http
          .post(`${api}/me/password`)
          .set(bearer(a.token))
          .send({ current: 'correct horse battery', password: 'a brand new password' })
      ).status,
    ).toBe(204);
    expect((await m.http.get(`${api}/me`).set(bearer(a.token))).status).toBe(200);
    expect((await m.http.get(`${api}/me`).set(bearer(other))).status).toBe(401);
    expect((await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'correct horse battery' })).status).toBe(401);
    expect((await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'a brand new password' })).status).toBe(200);
    expect((await m.http.post(`${api}/me/password`).send({ current: 'x', password: 'another new password' })).status).toBe(401);
    const stored = JSON.stringify(await m.app.database.all('SELECT password_hash FROM customers'));
    expect(stored).not.toContain('a brand new password');
  });

  it('a customer keeps at most ten sign-ins, and expired ones are removed', async () => {
    const a = await signUp(m);
    for (let i = 0; i < 14; i++) await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'correct horse battery' });
    const n = async () =>
      (await m.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM customer_sessions WHERE customer_id = ?', [a.customer.id]))!.n;
    expect(await n()).toBe(10);
    await m.app.database.run('UPDATE customer_sessions SET expires_at = ? WHERE customer_id = ?', [
      new Date(Date.now() - 1000).toISOString(),
      a.customer.id,
    ]);
    await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'correct horse battery' });
    expect(await n()).toBe(1); // the expired ones went, the new one is the only one
  });
});

describe('transport and limits', () => {
  it('in production it tells browsers to use HTTPS only, and sets a permissions policy; otherwise it does not', async () => {
    const prod = await startMarket({ production: true, pull: false });
    const dev = await startMarket({ pull: false });
    try {
      const r = await prod.http.get(`${api}/healthz`);
      expect(r.headers['strict-transport-security']).toContain('max-age=');
      expect(r.headers['permissions-policy']).toContain('geolocation=()');
      expect((await dev.http.get(`${api}/healthz`)).headers['strict-transport-security']).toBeUndefined();
    } finally {
      await prod.close();
      await dev.close();
    }
  });

  it('one address cannot make an unlimited number of requests to anything', async () => {
    const m = await startMarket({ rateLimit: true, pull: false });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 640; i++) codes.push((await m.http.get(`${api}/healthz`)).status);
      expect(codes[0]).toBe(200);
      expect(codes).toContain(429);
    } finally {
      await m.close();
    }
  });
});
