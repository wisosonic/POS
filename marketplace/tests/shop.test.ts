import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { api, bearer, MARKET_TOKEN, PICTURE_NAME, signUp, startMarket, type Market } from './helpers';

// The online shop's own program (docs/22): its read copy of the catalog, accounts, and orders passed to HQ. HQ is played by a fake that records what it was asked.
let m: Market;
beforeAll(async () => {
  m = await startMarket();
});
afterAll(async () => {
  await m.close();
});
const rows = (zone: number, extra = '') => m.http.get(`${api}/catalog?zone=${zone}${extra}`);

describe('US-mk: the catalog the public sees', () => {
  it('lists the zones with whether each can take orders, and how old the copy is', async () => {
    const r = await m.http.get(`${api}/zones`);
    expect(r.body.data).toEqual([
      { id: 2, name: 'Achrafieh', feeLbp: 0, minOrderLbp: 0, open: false },
      { id: 1, name: 'Hamra', feeLbp: 50000, minOrderLbp: 10000, open: true },
    ]);
    expect(r.body.meta).toMatchObject({ rateLbpPerUsd: 90000, stale: false });
  });

  it('shows only what the zone’s shop can supply, at that shop’s price, with LBP worked out from the rate', async () => {
    const r = await rows(1);
    const names = r.body.data.map((p: { name: string }) => p.name);
    expect(names).toEqual(['Halloumi', 'Rice 1kg', 'Tea']); // the 4th has none; sorted by name
    const rice = r.body.data.find((p: { name: string }) => p.name === 'Rice 1kg');
    expect(rice).toMatchObject({ price: { minor: 12000, currency: 'LBP' }, priceLbp: 12000, availableMilli: 5000 }); // the shop's own price
    const tea = r.body.data.find((p: { name: string }) => p.name === 'Tea');
    expect(tea).toMatchObject({ price: { minor: 200, currency: 'USD' }, priceLbp: 180000 });
    expect(r.body.data.find((p: { name: string }) => p.name === 'Halloumi')).toMatchObject({ fractional: true, unit: 'KG' });
    expect(r.body.total).toBe(3);
  });

  it('a zone whose shop has nothing, or one that does not exist, shows nothing / is refused', async () => {
    expect((await rows(2)).body.data).toEqual([]);
    const missing = await rows(99);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('ZONE_UNKNOWN');
  });

  it('searches by name, narrows by category, and pages', async () => {
    expect((await rows(1, '&q=rice')).body.data.map((p: { name: string }) => p.name)).toEqual(['Rice 1kg']);
    expect((await rows(1, '&category=2')).body.data.map((p: { name: string }) => p.name)).toEqual(['Tea']);
    const first = await rows(1, '&limit=2');
    expect(first.body.data).toHaveLength(2);
    expect(first.body.total).toBe(3);
    expect((await rows(1, '&limit=2&offset=2')).body.data).toHaveLength(1);
    const cats = await m.http.get(`${api}/categories?zone=1`);
    expect(cats.body.data).toEqual(
      [
        { id: 1, name: 'Pantry', count: 2 },
        { id: 2, name: 'Drinks', count: 1 },
      ].sort((a, b) => a.name.localeCompare(b.name)),
    );
  });

  it('treats what a person types as plain text: % and _ match themselves, and nothing is run', async () => {
    m.hq.state.available['1:4'] = 1000;
    await m.app.puller.tick();
    expect((await rows(1, `&q=${encodeURIComponent('50%')}`)).body.data.map((p: { name: string }) => p.name)).toEqual(['50% off_sale']);
    expect((await rows(1, `&q=${encodeURIComponent('%')}`)).body.data).toHaveLength(1); // only the name with a real %
    expect((await rows(1, `&q=${encodeURIComponent("'; DROP TABLE products; --")}`)).body.data).toEqual([]);
    expect((await rows(1)).body.total).toBe(4);
    m.hq.state.available['1:4'] = 0;
    await m.app.puller.tick();
  });

  it('never exposes cost, supplier, stock levels of other shops or HQ’s own words', async () => {
    const text = JSON.stringify((await rows(1)).body) + JSON.stringify((await m.http.get(`${api}/zones`)).body);
    expect(text).not.toMatch(/cost|supplier|stockAlert|branchId|branch_id|token/i);
  });

  it('a new pull replaces the copy; when HQ fails the last copy stays and nothing breaks', async () => {
    m.hq.state.available['1:1'] = 1000;
    await m.app.puller.tick();
    expect((await rows(1, '&q=rice')).body.data[0].availableMilli).toBe(1000);
    m.hq.state.failFeed = true;
    await m.app.puller.tick();
    expect((await rows(1, '&q=rice')).body.data[0].availableMilli).toBe(1000); // the last copy
    const meta = await m.app.database.one<{ last_error: string }>('SELECT last_error FROM catalog_meta');
    expect(meta?.last_error).toMatch(/500/);
    m.hq.state.failFeed = false;
    m.hq.state.available['1:1'] = 5000;
    await m.app.puller.tick();
    expect((await rows(1, '&q=rice')).body.data[0].availableMilli).toBe(5000);
  });

  it('says so when the copy is old', async () => {
    await m.app.database.run(`UPDATE catalog_meta SET pulled_at = ?`, [new Date(Date.now() - 30 * 60_000).toISOString()]);
    expect((await m.http.get(`${api}/zones`)).body.meta.stale).toBe(true);
    await m.app.puller.tick();
    expect((await m.http.get(`${api}/zones`)).body.meta.stale).toBe(false);
  });

  it('only calls HQ with its own token and only for the narrow market API', async () => {
    expect(m.hq.seen.length).toBeGreaterThan(0);
    for (const s of m.hq.seen) {
      expect(s.token).toBe(MARKET_TOKEN);
      expect(s.path).toMatch(/^\/api\/v1\/market\//);
    }
  });
});

describe('US-mk: pictures', () => {
  it('are fetched from HQ once, checked against the name made from their content, kept, and served with long caching', async () => {
    const first = await m.http.get(`${api}/pictures/${PICTURE_NAME}`);
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('image/png');
    expect(first.headers['cache-control']).toContain('immutable');
    expect(existsSync(join(m.picturesDir, PICTURE_NAME))).toBe(true);
    const asked = m.hq.seen.filter((s) => s.path.includes('/pictures/')).length;
    await m.http.get(`${api}/pictures/${PICTURE_NAME}`);
    expect(m.hq.seen.filter((s) => s.path.includes('/pictures/')).length).toBe(asked); // from the shop's own folder now
  });

  it('refuses a name of any other shape, and bytes that do not match their name', async () => {
    for (const bad of ['..%2Fmarket.db', 'passwd', `${PICTURE_NAME}x`, 'AAAAAAAAAAAAAAAAAAAAAAAA.png'])
      expect((await m.http.get(`${api}/pictures/${bad}`)).status).toBe(404);
    m.hq.state.picture = Buffer.from('not what the name says');
    const other = 'abcdefabcdefabcdefabcdef.png';
    expect((await m.http.get(`${api}/pictures/${other}`)).status).toBe(404);
    expect(existsSync(join(m.picturesDir, other))).toBe(false);
  });
});

describe('US-mk: customer accounts', () => {
  it('sign up with a phone and a password, then see yourself, and never the password or its hash', async () => {
    const a = await signUp(m);
    expect(a.res.status).toBe(201);
    expect(a.customer).toMatchObject({ name: 'Rima Haddad' });
    const me = await m.http.get(`${api}/me`).set(bearer(a.token));
    expect(me.body.customer.id).toBe(a.customer.id);
    expect(JSON.stringify([a.res.body, me.body])).not.toMatch(/password|hash/i);
    const stored = JSON.stringify(await m.app.database.all('SELECT * FROM customer_sessions'));
    expect(stored).not.toContain(a.token); // only a hash of the token is kept
  });

  it('one phone, one account, however it is written; a short password or a bad phone is refused', async () => {
    const a = await signUp(m);
    const again = await m.http
      .post(`${api}/auth/signup`)
      .send({ name: 'Other', phone: `+961 ${a.phone.slice(1)}`, password: 'another long password' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('PHONE_TAKEN');
    expect((await m.http.post(`${api}/auth/signup`).send({ name: 'X Y', phone: '03 555 111', password: 'short' })).status).toBe(400);
    expect(
      (await m.http.post(`${api}/auth/signup`).send({ name: 'X Y', phone: 'abc', password: 'long enough pass' })).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it('signs in with the same phone written another way; a wrong phone and a wrong password get the same answer', async () => {
    const a = await signUp(m);
    const ok = await m.http
      .post(`${api}/auth/login`)
      .send({ phone: `00961${a.phone.slice(1).replace(/ /g, '')}`, password: 'correct horse battery' });
    expect(ok.status).toBe(200);
    expect(ok.body.customer.id).toBe(a.customer.id);
    const wrongPassword = await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'nope nope nope' });
    const unknownPhone = await m.http.post(`${api}/auth/login`).send({ phone: '03 999 888', password: 'nope nope nope' });
    expect(wrongPassword.status).toBe(401);
    expect(unknownPhone.status).toBe(401);
    expect(wrongPassword.body.detail).toBe(unknownPhone.body.detail);
    expect(wrongPassword.body.code).toBe(unknownPhone.body.code);
  });

  it('locks a phone after five wrong tries, even for the right password, for a while', async () => {
    const a = await signUp(m);
    for (let i = 0; i < 5; i++)
      expect((await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: `wrong ${i} wrong` })).status).toBe(401);
    const locked = await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'correct horse battery' });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('ACCOUNT_LOCKED');
    await m.app.database.run('UPDATE customers SET locked_until = ? WHERE id = ?', [
      new Date(Date.now() - 1000).toISOString(),
      a.customer.id,
    ]);
    expect((await m.http.post(`${api}/auth/login`).send({ phone: a.phone, password: 'correct horse battery' })).status).toBe(200);
  });

  it('signing out ends that sign-in; an expired one is refused', async () => {
    const a = await signUp(m);
    expect((await m.http.post(`${api}/auth/logout`).set(bearer(a.token)).send({})).status).toBe(204);
    expect((await m.http.get(`${api}/me`).set(bearer(a.token))).status).toBe(401);
    const b = await signUp(m);
    await m.app.database.run('UPDATE customer_sessions SET expires_at = ?', [new Date(Date.now() - 1000).toISOString()]);
    expect((await m.http.get(`${api}/me`).set(bearer(b.token))).status).toBe(401);
  });

  it('saved addresses belong to their owner, with a limit', async () => {
    const a = await signUp(m);
    const b = await signUp(m);
    const added = await m.http
      .post(`${api}/me/addresses`)
      .set(bearer(a.token))
      .send({ label: 'Home', zoneId: 1, text: 'Hamra, Bliss street' });
    expect(added.status).toBe(201);
    expect((await m.http.get(`${api}/me/addresses`).set(bearer(a.token))).body.data).toHaveLength(1);
    expect((await m.http.get(`${api}/me/addresses`).set(bearer(b.token))).body.data).toEqual([]);
    expect((await m.http.delete(`${api}/me/addresses/${added.body.id}`).set(bearer(b.token))).status).toBe(404);
    expect((await m.http.delete(`${api}/me/addresses/${added.body.id}`).set(bearer(a.token))).status).toBe(204);
    for (let i = 0; i < 10; i++)
      await m.http
        .post(`${api}/me/addresses`)
        .set(bearer(a.token))
        .send({ label: `A${i}`, text: `Address number ${i}` });
    expect((await m.http.post(`${api}/me/addresses`).set(bearer(a.token)).send({ label: 'One more', text: 'Too many' })).body.code).toBe(
      'TOO_MANY_ADDRESSES',
    );
  });
});

describe('US-mk: orders are passed to HQ', () => {
  const order = { zoneId: 1, address: 'Hamra, Bliss street, building 4', lines: [{ productId: 1, qty: '2' }] };
  const key = (n: string) => ({ 'Idempotency-Key': `shop-key-${n}-0001` });

  it('needs a sign-in and an Idempotency-Key', async () => {
    expect((await m.http.post(`${api}/orders`).set(key('a')).send(order)).status).toBe(401);
    const a = await signUp(m);
    const none = await m.http.post(`${api}/orders`).set(bearer(a.token)).send(order);
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('tells HQ who is ordering from the sign-in (never from the request), forwards the key, and passes HQ’s answer back', async () => {
    const a = await signUp(m, 'Real Customer');
    const res = await m.http
      .post(`${api}/orders`)
      .set(bearer(a.token))
      .set(key('b'))
      .send({ ...order, customer: { id: 999, name: 'Someone Else', phone: '03 000 000' }, totalLbp: 1 });
    expect(res.status).toBe(201);
    const sent = [...m.hq.seen].reverse().find((s) => s.path.endsWith('/market/orders') && s.method === 'POST')!;
    expect(sent.idempotencyKey).toBe('shop-key-b-0001');
    expect(sent.body).toMatchObject({
      customer: { id: a.customer.id, name: 'Real Customer', phone: a.customer.phone },
      zoneId: 1,
      lines: order.lines,
    });
    expect(JSON.stringify(sent.body)).not.toMatch(/totalLbp|Someone Else|999/);
  });

  it('shows a customer only their own orders, and cancels them', async () => {
    const a = await signUp(m);
    const b = await signUp(m);
    const made = await m.http.post(`${api}/orders`).set(bearer(a.token)).set(key('c')).send(order);
    const id = made.body.order.id;
    expect((await m.http.get(`${api}/orders`).set(bearer(a.token))).body.data.map((o: { id: number }) => o.id)).toContain(id);
    expect((await m.http.get(`${api}/orders`).set(bearer(b.token))).body.data).toEqual([]);
    expect((await m.http.get(`${api}/orders/${id}`).set(bearer(b.token))).status).toBe(404);
    expect((await m.http.post(`${api}/orders/${id}/cancel`).set(bearer(b.token)).send({})).status).toBe(404);
    const done = await m.http.post(`${api}/orders/${id}/cancel`).set(bearer(a.token)).send({});
    expect(done.body.order.status).toBe('cancelled');
  });

  it('passes on what a customer needs from a refusal (what is short, the smallest order) and hides HQ’s own trouble', async () => {
    const a = await signUp(m);
    m.hq.state.refuseOrder = {
      status: 409,
      body: { code: 'NOT_ENOUGH_STOCK', detail: 'Some items…', short: [{ productId: 1, name: 'Rice 1kg', availableMilli: 1000 }] },
    };
    const short = await m.http.post(`${api}/orders`).set(bearer(a.token)).set(key('d')).send(order);
    expect(short.status).toBe(409);
    expect(short.body.code).toBe('NOT_ENOUGH_STOCK');
    expect(short.body.short).toEqual([{ productId: 1, name: 'Rice 1kg', availableMilli: 1000 }]);
    m.hq.state.refuseOrder = {
      status: 422,
      body: { code: 'BELOW_MINIMUM', detail: 'The smallest order…', minOrderLbp: 10000, subtotalLbp: 2500 },
    };
    expect((await m.http.post(`${api}/orders`).set(bearer(a.token)).set(key('e')).send(order)).body).toMatchObject({
      code: 'BELOW_MINIMUM',
      minOrderLbp: 10000,
    });
    m.hq.state.refuseOrder = { status: 401, body: { code: 'MARKET_UNKNOWN', detail: 'secret internal words' } };
    const hidden = await m.http.post(`${api}/orders`).set(bearer(a.token)).set(key('f')).send(order);
    expect(hidden.status).toBe(503);
    expect(hidden.body.code).toBe('SHOP_UNAVAILABLE');
    expect(JSON.stringify(hidden.body)).not.toContain('secret internal words');
    m.hq.state.refuseOrder = undefined;
  });

  it('says the shop is unavailable (not a crash) when HQ cannot be reached', async () => {
    const lone = await startMarket({ pull: false });
    try {
      await lone.hq.stop();
      const a = await signUp(lone);
      const res = await lone.http.post(`${api}/orders`).set(bearer(a.token)).set(key('g')).send(order);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('SHOP_UNAVAILABLE');
    } finally {
      await lone.app.close();
    }
  });
});
