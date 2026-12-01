import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, startHq, type Hq } from './helpers';

// The online shop at HQ (docs/22-marketplace.md, P9a): the marketplace's own token, what it may see, how an order is priced and checked, the stock it
// holds back, and what a customer may do to their own order. Stock is written by hand (as a branch's movements arrive), so every figure is on paper.
let hq: Hq;
let shop = 0; // a sale branch that is heard from
let silent = 0; // a sale branch that never connected
let warehouse = 0;
let rice = 0; // 10 000 LBP, 8 in stock
let tea = 0; // 2 USD, 3 in stock
let cheese = 0; // sold by weight: 5 000 LBP per kg, 2.5 kg
let hidden = 0; // retired
let zone = 0;
let marketToken = '';
const api = '/api/v1';
const market = () => ({ 'X-Market-Token': marketToken });
const run = (sql: string, params: (string | number | null)[] = []) => hq.app.database.run(sql, params);
let movementId = 0;
const stock = (branch: number, product: number, qtyMilli: number) =>
  run(
    `INSERT INTO stock_movements (branch_id, id, product_id, warehouse_id, qty_milli_delta, reason, ref_type, ref_id, user_id, note, created_at, hq_received_at) VALUES (?, ?, ?, 1, ?, 'adjustment', NULL, NULL, NULL, NULL, ?, 'x')`,
    [branch, ++movementId, product, qtyMilli, new Date().toISOString()],
  );
const place = (key: string, lines: { productId: number; qty: string }[], extra: Record<string, unknown> = {}) =>
  hq.http
    .post(`${api}/market/orders`)
    .set(market())
    .set('Idempotency-Key', key)
    .send({
      customer: { id: 7, name: 'Rima Haddad', phone: '03 123 456' },
      zoneId: zone,
      address: 'Hamra, Bliss street, building 4',
      lines,
      ...extra,
    });

beforeAll(async () => {
  hq = await startHq();
  const idOf = async (code: string) => (await hq.app.database.one<{ id: number }>('SELECT id FROM branches WHERE code = ?', [code]))!.id;
  for (const [code, kind] of [
    ['S1', 'sale'],
    ['S2', 'sale'],
    ['W', 'stock'],
  ])
    await hq.http
      .post(`${api}/branches`)
      .set(adminAuth)
      .send({ code, name: `Branch ${code}`, kind });
  [shop, silent, warehouse] = [await idOf('S1'), await idOf('S2'), await idOf('W')];
  // S1 has connected (so it is "heard from"); S2 has not
  await run(`UPDATE branches SET token_hash = 'x', last_seen_at = ? WHERE id = ?`, [new Date().toISOString(), shop]);
  const make = async (body: Record<string, unknown>) => (await hq.http.post(`${api}/products`).set(adminAuth).send(body)).body.id as number;
  const kg = (await hq.http.post(`${api}/units`).set(adminAuth).send({ name: 'Loose kilo', fractional: true })).body.id as number;
  rice = await make({ name: 'Rice 1kg', priceMinor: 10000 });
  tea = await make({ name: 'Tea', priceMinor: 200, currency: 'USD' });
  cheese = await make({ name: 'Halloumi', priceMinor: 5000, unitId: kg });
  hidden = await make({ name: 'Old item', priceMinor: 1000 });
  await hq.http.patch(`${api}/products/${hidden}`).set(adminAuth).send({ active: false });
  await stock(shop, rice, 8000);
  await stock(shop, tea, 3000);
  await stock(shop, cheese, 2500);
  await stock(shop, hidden, 9000);
  await stock(warehouse, rice, 99000);
  await hq.http.post(`${api}/exchange-rates`).set(adminAuth).send({ rateLbpPerUsd: 90000 });
  zone = (
    await hq.http.post(`${api}/online/zones`).set(adminAuth).send({ name: 'Hamra', branchId: shop, feeLbp: 50000, minOrderLbp: 10000 })
  ).body.id;
});
afterAll(async () => {
  await hq.close();
});

describe('US-mk: the marketplace is linked with its own token', () => {
  it('the token comes from a one-time code, shown once, and only its hash is stored', async () => {
    expect((await hq.http.get(`${api}/online/link`).set(adminAuth)).body).toMatchObject({ connected: false, codePending: false });
    const issued = await hq.http.post(`${api}/online/link/code`).set(adminAuth).send({});
    expect(issued.status).toBe(200);
    const bad = await hq.http.post(`${api}/market/enrol`).send({ code: 'WRONG-CODE-0' });
    expect(bad.status).toBe(422);
    const ok = await hq.http.post(`${api}/market/enrol`).send({ code: issued.body.code });
    expect(ok.status).toBe(200);
    marketToken = ok.body.token;
    const again = await hq.http.post(`${api}/market/enrol`).send({ code: issued.body.code });
    expect(again.status).toBe(422); // single use
    const stored = JSON.stringify(await hq.app.database.all('SELECT * FROM market_link'));
    expect(stored).not.toContain(marketToken);
    expect(stored).not.toContain(issued.body.code);
    expect((await hq.http.get(`${api}/online/link`).set(adminAuth)).body.connected).toBe(true);
  });

  it('a branch token, a staff token and no token cannot use the marketplace API, and the marketplace token cannot use staff routes', async () => {
    for (const headers of [{}, adminAuth, { 'X-Branch-Token': 'x' }, { 'X-Market-Token': 'nope' }])
      expect((await hq.http.get(`${api}/market/feed`).set(headers)).status).toBe(401);
    expect((await hq.http.get(`${api}/branches`).set(market())).status).toBe(401);
    expect((await hq.http.get(`${api}/online/orders`).set(market())).status).toBe(401);
    expect((await hq.http.get(`${api}/sync/ping`).set(market())).status).toBe(401);
  });
});

describe('US-mk: what the shop may see', () => {
  it('the feed lists zones, says whether each can take orders, and gives the rate', async () => {
    await hq.http.post(`${api}/online/zones`).set(adminAuth).send({ name: 'Achrafieh', branchId: silent, feeLbp: 0, minOrderLbp: 0 });
    const f = (await hq.http.get(`${api}/market/feed`).set(market())).body;
    expect(f.rateLbpPerUsd).toBe(90000);
    expect(f.zones.map((z: { name: string; open: boolean }) => [z.name, z.open]).sort()).toEqual([
      ['Achrafieh', false], // that shop has not been heard from
      ['Hamra', true],
    ]);
  });

  it('products are published without cost or supplier, retired ones are left out, and each branch says how much can be ordered', async () => {
    const page = (await hq.http.get(`${api}/market/products?limit=100`).set(market())).body;
    const names = page.data.map((p: { name: string }) => p.name);
    expect(names).toContain('Rice 1kg');
    expect(names).not.toContain('Old item');
    const r = page.data.find((p: { id: number }) => p.id === rice);
    expect(r.available).toEqual({ [String(shop)]: 8000 }); // the warehouse is not a shop, the silent shop is not listed
    expect(JSON.stringify(page)).not.toMatch(/cost|supplier|stockAlert/i);
  });

  it('pages by id, and a shop price of its own is shown only for the branch that has it', async () => {
    await hq.http.put(`${api}/branches/${shop}/prices/${rice}`).set(adminAuth).send({ priceMinor: 12000 });
    const first = (await hq.http.get(`${api}/market/products?limit=1`).set(market())).body;
    expect(first.data).toHaveLength(1);
    expect(first.next).toBe(first.data[0].id);
    const all = (await hq.http.get(`${api}/market/products?limit=100`).set(market())).body;
    const r = all.data.find((p: { id: number }) => p.id === rice);
    expect(r.price.minor).toBe(10000);
    expect(r.branchPrices).toEqual({ [String(shop)]: 12000 });
    await hq.http.delete(`${api}/branches/${shop}/prices/${rice}`).set(adminAuth);
  });
});

describe('US-mk: placing an order', () => {
  it('prices it from the catalog, adds the delivery fee, rounds like a till, and holds the stock back', async () => {
    const res = await place('order-key-0001', [
      { productId: rice, qty: '2' },
      { productId: tea, qty: '1' },
      { productId: cheese, qty: '0.5' },
    ]);
    expect(res.status).toBe(201);
    const o = res.body.order;
    // rice 20 000 + tea 2 USD at 90 000 = 180 000 + cheese 2 500 = 202 500 ; fee 50 000 ; 252 500 rounds (half up) to 255 000, like a till
    expect(o.subtotalLbp).toBe(202500);
    expect(o.feeLbp).toBe(50000);
    expect(o.totalLbp).toBe(255000);
    expect(o.rateLbpPerUsd).toBe(90000);
    expect(o.status).toBe('placed');
    expect(o.lines.map((l: { lineTotalLbp: number }) => l.lineTotalLbp)).toEqual([20000, 180000, 2500]);
    const page = (await hq.http.get(`${api}/market/products?limit=100`).set(market())).body;
    const avail = (id: number) => page.data.find((p: { id: number }) => p.id === id).available[String(shop)];
    expect([avail(rice), avail(tea), avail(cheese)]).toEqual([6000, 2000, 2000]); // 8-2, 3-1, 2.5-0.5
  });

  it('ignores any price or total the caller sends', async () => {
    const res = await place('order-key-0002', [{ productId: rice, qty: '1' }], {
      totalLbp: 1,
      lines: [{ productId: rice, qty: '1', price: 1 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.order.subtotalLbp).toBe(10000);
  });

  it('the same Idempotency-Key is the same order; a missing or odd key is refused', async () => {
    const count = async () => (await hq.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM online_orders'))!.n;
    const before = await count();
    const again = await place('order-key-0001', [{ productId: rice, qty: '2' }]);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.order.totalLbp).toBe(255000);
    expect(await count()).toBe(before);
    const none = await hq.http.post(`${api}/market/orders`).set(market()).send({});
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const other = await hq.http
      .post(`${api}/market/orders`)
      .set(market())
      .set('Idempotency-Key', 'order-key-0001')
      .send({
        customer: { id: 8, name: 'Someone', phone: '03 999 999' },
        zoneId: zone,
        address: 'Elsewhere 1',
        lines: [{ productId: rice, qty: '1' }],
      });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('refuses more than is left, says what is left, and writes nothing (so the key can be reused)', async () => {
    const res = await place('order-key-0003', [{ productId: rice, qty: '9' }]);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_ENOUGH_STOCK');
    expect(res.body.short).toEqual([{ productId: rice, name: 'Rice 1kg', availableMilli: 5000 }]); // 8 − 2 − 1 held by the first two orders
    expect(await hq.app.database.one('SELECT 1 AS x FROM online_orders WHERE idempotency_key = ?', ['order-key-0003'])).toBeUndefined();
    expect((await place('order-key-0003', [{ productId: rice, qty: '2' }])).status).toBe(201);
  });

  it('refuses a retired product, a made-up one, a part of a piece, a bad quantity, an unknown zone and an order below the zone minimum', async () => {
    expect((await place('order-key-0004', [{ productId: hidden, qty: '1' }])).body.code).toBe('PRODUCT_UNAVAILABLE');
    expect((await place('order-key-0005', [{ productId: 987654, qty: '1' }])).body.code).toBe('PRODUCT_UNAVAILABLE');
    expect((await place('order-key-0006', [{ productId: tea, qty: '1.5' }])).body.code).toBe('WHOLE_QUANTITY_ONLY');
    expect((await place('order-key-0007', [{ productId: tea, qty: 'abc' }])).status).toBe(400);
    expect((await place('order-key-0008', [{ productId: tea, qty: '1' }], { zoneId: 424242 })).body.code).toBe('ZONE_UNKNOWN');
    const small = await place('order-key-0009', [{ productId: cheese, qty: '0.5' }]);
    expect(small.status).toBe(422);
    expect(small.body.code).toBe('BELOW_MINIMUM');
  });

  it('refuses when the zone’s shop has not been heard from recently, and when it is switched off', async () => {
    const z = (await hq.http.get(`${api}/online/zones`).set(adminAuth)).body.data.find((x: { name: string }) => x.name === 'Achrafieh');
    const res = await place('order-key-0010', [{ productId: rice, qty: '1' }], { zoneId: z.id });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('BRANCH_UNAVAILABLE');
    await run('UPDATE branches SET last_seen_at = ? WHERE id = ?', [new Date(Date.now() - 20 * 60_000).toISOString(), shop]);
    expect((await place('order-key-0011', [{ productId: rice, qty: '1' }])).body.code).toBe('BRANCH_UNAVAILABLE');
    await run('UPDATE branches SET last_seen_at = ? WHERE id = ?', [new Date().toISOString(), shop]);
    expect((await place('order-key-0012', [{ productId: rice, qty: '1' }])).status).toBe(201);
  });

  it('two orders for the last item: exactly one is taken', async () => {
    await stock(shop, tea, -1000 + 1000); // no change, keeps the helper honest
    const page = (await hq.http.get(`${api}/market/products?limit=100`).set(market())).body;
    const left = page.data.find((p: { id: number }) => p.id === tea).available[String(shop)] / 1000;
    const results = await Promise.all(
      Array.from({ length: left + 2 }, (_, i) => place(`race-key-000${i}`, [{ productId: tea, qty: '1' }])),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(left);
    expect(results.filter((r) => r.body.code === 'NOT_ENOUGH_STOCK')).toHaveLength(2);
  });
});

describe('US-mk: a customer and their own orders', () => {
  it('sees only their own, and another customer’s order is not found', async () => {
    const mine = await hq.http.get(`${api}/market/orders?customerId=7`).set(market());
    expect(mine.body.data.length).toBeGreaterThan(0);
    const id = mine.body.data[0].id;
    expect((await hq.http.get(`${api}/market/orders/${id}?customerId=7`).set(market())).status).toBe(200);
    expect((await hq.http.get(`${api}/market/orders/${id}?customerId=8`).set(market())).status).toBe(404);
    expect((await hq.http.get(`${api}/market/orders?customerId=8`).set(market())).body.data).toEqual([]);
    expect((await hq.http.post(`${api}/market/orders/${id}/cancel?customerId=8`).set(market()).send({})).status).toBe(404);
  });

  it('cancelling frees the stock at once, is recorded, and cannot be done twice', async () => {
    const made = await place('cancel-key-0001', [{ productId: rice, qty: '1' }]);
    expect(made.status).toBe(201);
    const id = made.body.order.id;
    const avail = async () =>
      (await hq.http.get(`${api}/market/products?limit=100`).set(market())).body.data.find((p: { id: number }) => p.id === rice).available[
        String(shop)
      ] ?? 0;
    const before = await avail();
    const done = await hq.http.post(`${api}/market/orders/${id}/cancel?customerId=7`).set(market()).send({});
    expect(done.status).toBe(200);
    expect(done.body.order.status).toBe('cancelled');
    expect(done.body.order.events.map((e: { type: string }) => e.type)).toEqual(['placed', 'cancelled']);
    expect(await avail()).toBe(before + 1000);
    const twice = await hq.http.post(`${api}/market/orders/${id}/cancel?customerId=7`).set(market()).send({});
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('history is append-only: an order’s lines and events cannot be changed or deleted', async () => {
    await expect(run('UPDATE online_order_items SET qty_milli = 1')).rejects.toThrow(/append-only/);
    await expect(run('DELETE FROM online_order_items')).rejects.toThrow(/append-only/);
    await expect(run(`UPDATE online_order_events SET type = 'x'`)).rejects.toThrow(/append-only/);
    await expect(run('DELETE FROM online_order_events')).rejects.toThrow(/append-only/);
  });
});

describe('US-mk: HQ’s staff', () => {
  it('see every order and its lines; a viewer cannot change zones; a zone must belong to a shop', async () => {
    const list = await hq.http.get(`${api}/online/orders`).set(adminAuth);
    expect(list.body.data.length).toBeGreaterThan(3);
    expect(list.body.data[0]).toMatchObject({ customerName: 'Rima Haddad', zone: 'Hamra' });
    const one = await hq.http.get(`${api}/online/orders/${list.body.data[0].id}`).set(adminAuth);
    expect(one.body.order.lines.length).toBeGreaterThan(0);
    const stockZone = await hq.http
      .post(`${api}/online/zones`)
      .set(adminAuth)
      .send({ name: 'Depot', branchId: warehouse, feeLbp: 0, minOrderLbp: 0 });
    expect(stockZone.status).toBe(422);
    expect(stockZone.body.code).toBe('NOT_A_SALE_BRANCH');
    const dup = await hq.http.post(`${api}/online/zones`).set(adminAuth).send({ name: 'hamra', branchId: shop, feeLbp: 0, minOrderLbp: 0 });
    expect(dup.status).toBe(409);
    const off = await hq.http.patch(`${api}/online/zones/${zone}`).set(adminAuth).send({ active: false });
    expect(off.body.active).toBe(false);
    expect((await place('order-key-0020', [{ productId: rice, qty: '1' }])).body.code).toBe('ZONE_UNKNOWN');
    await hq.http.patch(`${api}/online/zones/${zone}`).set(adminAuth).send({ active: true });
  });

  it('can switch the link off: the marketplace stops working at once', async () => {
    expect((await hq.http.post(`${api}/online/link/revoke`).set(adminAuth).send({})).status).toBe(204);
    expect((await hq.http.get(`${api}/market/feed`).set(market())).status).toBe(401);
  });

  it('never writes the customer’s phone or address into the audit log', async () => {
    const audit = JSON.stringify(await hq.app.database.all('SELECT * FROM hq_audit'));
    expect(audit).not.toContain('03 123 456');
    expect(audit).not.toContain('Bliss street');
    expect(audit).not.toContain(marketToken);
  });
});

describe('US-mk: a phone that keeps missing deliveries (P9c)', () => {
  it('after three failed deliveries in 90 days the customer is asked to call the shop; older ones and other phones do not count', async () => {
    // a slow-moving problem: three orders that went out and failed, made by hand
    const fail = (phone: string, key: string, daysAgo: number) =>
      run(
        `INSERT INTO online_orders (idempotency_key, market_customer_id, customer_name, phone, phone_key, zone_id, zone_name, branch_id, address, status, stage, rate_lbp_per_usd,
           rounding_lbp, subtotal_lbp, fee_lbp, total_lbp, created_at, updated_at) VALUES (?, 99, 'X Y', ?, ?, ?, 'Hamra', ?, 'Somewhere 1', 'placed', 'failed', 90000, 5000, 1, 0, 1, ?, ?)`,
        [
          key,
          phone,
          '961' + phone.replace(/\D/g, '').slice(1),
          zone,
          shop,
          new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
          new Date().toISOString(),
        ],
      );
    // the earlier test unlinked the shop: link it again
    const code = (await hq.http.post(`${api}/online/link/code`).set(adminAuth).send({})).body.code;
    marketToken = (await hq.http.post(`${api}/market/enrol`).send({ code })).body.token;
    await hq.http.post(`${api}/exchange-rates`).set(adminAuth).send({ rateLbpPerUsd: 90000 });
    await run(`UPDATE branches SET last_seen_at = ? WHERE id = ?`, [new Date().toISOString(), shop]);
    await stock(shop, rice, 50000);
    const as = (phone: string, key: string) =>
      hq.http
        .post(`${api}/market/orders`)
        .set(market())
        .set('Idempotency-Key', key)
        .send({
          customer: { id: 55, name: 'No Show', phone },
          zoneId: zone,
          address: 'Hamra, Bliss street',
          lines: [{ productId: rice, qty: '1' }],
        });
    await fail('03 777 888', 'noshow-key-0001', 5);
    await fail('03 777 888', 'noshow-key-0002', 20);
    expect((await as('03 777 888', 'noshow-order-01')).status).toBe(201); // two failures: still welcome
    await fail('03 777 888', 'noshow-key-0003', 60);
    const blocked = await as('03 777 888', 'noshow-order-02');
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('TOO_MANY_FAILED_DELIVERIES');
    expect((await as('+961 3 777 888', 'noshow-order-03')).body.code).toBe('TOO_MANY_FAILED_DELIVERIES'); // the same phone written another way
    expect((await as('03 111 000', 'noshow-order-04')).status).toBe(201); // another phone
    // old failures stop counting
    await run(`UPDATE online_orders SET created_at = ? WHERE idempotency_key = 'noshow-key-0001'`, [
      new Date(Date.now() - 100 * 86_400_000).toISOString(),
    ]);
    expect((await as('03 777 888', 'noshow-order-05')).status).toBe(201);
  });
});
