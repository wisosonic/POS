import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, startHq, type Hq } from './helpers';

// The brakes on online orders (docs/22 §11, P9d): a customer or a phone with too many live orders is asked to wait, and one order cannot hold a silly amount.
let hq: Hq;
let zone = 0;
let rice = 0;
let token = '';
const api = '/api/v1';
const run = (sql: string, p: (string | number | null)[] = []) => hq.app.database.run(sql, p);
let n = 0;
const place = (customerId: number, phone: string, qty = '1') =>
  hq.http
    .post(`${api}/market/orders`)
    .set({ 'X-Market-Token': token })
    .set('Idempotency-Key', `limit-key-${String(++n).padStart(4, '0')}`)
    .send({
      customer: { id: customerId, name: 'Some Body', phone },
      zoneId: zone,
      address: 'Hamra, Bliss street',
      lines: [{ productId: rice, qty }],
    });

beforeAll(async () => {
  hq = await startHq({ maxOpenOrders: 2 });
  await hq.http.post(`${api}/exchange-rates`).set(adminAuth).send({ rateLbpPerUsd: 90000 });
  await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'S1', name: 'Shop', kind: 'sale' });
  const shop = (await hq.app.database.one<{ id: number }>("SELECT id FROM branches WHERE code = 'S1'"))!.id;
  await run(`UPDATE branches SET token_hash = 'x', last_seen_at = ? WHERE id = ?`, [new Date().toISOString(), shop]);
  rice = (await hq.http.post(`${api}/products`).set(adminAuth).send({ name: 'Rice', priceMinor: 1000 })).body.id;
  await run(
    `INSERT INTO stock_movements (branch_id, id, product_id, warehouse_id, qty_milli_delta, reason, created_at, hq_received_at) VALUES (?, 1, ?, 1, 900000, 'adjustment', ?, 'x')`,
    [shop, rice, new Date().toISOString()],
  );
  zone = (await hq.http.post(`${api}/online/zones`).set(adminAuth).send({ name: 'Hamra', branchId: shop, feeLbp: 0, minOrderLbp: 0 })).body
    .id;
  const code = (await hq.http.post(`${api}/online/link/code`).set(adminAuth).send({})).body.code;
  token = (await hq.http.post(`${api}/market/enrol`).send({ code })).body.token;
});
afterAll(async () => {
  await hq.close();
});

describe('US-mk: the brakes on online orders', () => {
  it('a customer with two live orders (the limit here) must wait, and finishing or cancelling one makes room', async () => {
    const first = await place(1, '03 100 001');
    expect((await place(1, '03 100 001')).status).toBe(201);
    const blocked = await place(1, '03 100 001');
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('TOO_MANY_OPEN_ORDERS');
    expect((await place(2, '03 100 002')).status).toBe(201); // another customer is not affected
    await hq.http.post(`${api}/market/orders/${first.body.order.id}/cancel?customerId=1`).set({ 'X-Market-Token': token }).send({});
    expect((await place(1, '03 100 001')).status).toBe(201);
  });

  it('the same phone under another account counts too, and a replay of an order already placed is not refused by the limit', async () => {
    expect((await place(3, '03 100 003')).status).toBe(201);
    expect((await place(4, '+961 3 100 003')).status).toBe(201);
    expect((await place(5, '03 100 003')).body.code).toBe('TOO_MANY_OPEN_ORDERS'); // a third account on the same phone
    const again = await hq.http
      .post(`${api}/market/orders`)
      .set({ 'X-Market-Token': token })
      .set('Idempotency-Key', `limit-key-${String(n - 1).padStart(4, '0')}`)
      .send({
        customer: { id: 4, name: 'Some Body', phone: '+961 3 100 003' },
        zoneId: zone,
        address: 'Hamra, Bliss street',
        lines: [{ productId: rice, qty: '1' }],
      });
    expect([200, 201]).toContain(again.status);
  });

  it('one order cannot ask for a silly quantity of one item, even split over lines', async () => {
    const big = await place(9, '03 100 009', '101');
    expect(big.status).toBe(422);
    expect(big.body.code).toBe('QUANTITY_TOO_LARGE');
    const split = await hq.http
      .post(`${api}/market/orders`)
      .set({ 'X-Market-Token': token })
      .set('Idempotency-Key', 'limit-split-0001')
      .send({
        customer: { id: 9, name: 'Some Body', phone: '03 100 009' },
        zoneId: zone,
        address: 'Hamra, Bliss street',
        lines: [
          { productId: rice, qty: '60' },
          { productId: rice, qty: '60' },
        ],
      });
    expect(split.body.code).toBe('QUANTITY_TOO_LARGE');
    expect((await place(9, '03 100 009', '100')).status).toBe(201); // exactly the limit is fine
  });
});
