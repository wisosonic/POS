import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startCtx, type TestCtx } from '../helpers/app';
import { isUniqueViolation } from '@pos/core/adapter';

// Online orders at the branch (docs/22 §9, P9b): a manager takes an order HQ sent down, packs it, sends it out and records the delivery (a cash sale) or the
// failure. HQ is played by a stub that answers the one call the branch makes to it (accept). The orders are written into the branch's tables the way the
// sync from HQ writes them (HQ's id is the id here).
let c: TestCtx;
let cashier: string;
let manager: string;
let hq: Server;
let hqSeen: { path: string; token: string | undefined }[] = [];
let hqAnswer: { status: number } = { status: 200 };
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const run = (sql: string, params: (string | number | null)[] = []) => c.app.database.run(sql, params);
const one = <T>(sql: string, params: (string | number | null)[] = []) => c.app.database.one<T>(sql, params);
const all = <T>(sql: string, params: (string | number | null)[] = []) => c.app.database.all<T>(sql, params);
const post = (path: string, body: object = {}, token = manager) => c.http.post(`${api}${path}`).set(auth(token)).send(body);
const get = (path: string, token = manager) => c.http.get(`${api}${path}`).set(auth(token));

let towel = 0;
let usd = 0;
let kg = 0;
const stockOf = async (id: number) =>
  (await one<{ n: number }>('SELECT COALESCE(SUM(qty_milli), 0) AS n FROM stock_levels WHERE product_id = ?', [id]))!.n;
const ledgerOf = async (id: number) =>
  (await one<{ n: number }>('SELECT COALESCE(SUM(qty_milli_delta), 0) AS n FROM stock_movements WHERE product_id = ?', [id]))!.n;

/** An order as HQ would have sent it: 2 towels at 75,000, 1 box priced $2.50 (225,000 at 90,000), delivery 50,000 = 425,000. */
async function placeOrder(id: number, over: { status?: string; kgQty?: number } = {}) {
  await run(
    `INSERT INTO online_orders (id, customer_name, phone, zone_name, address, note, rate_lbp_per_usd, rounding_lbp, subtotal_lbp, fee_lbp, total_lbp, status, created_at)
     VALUES (?, 'Rima Haddad', '03 123 456', 'Hamra', 'Hamra, Bliss street, building 4', 'ring twice', 90000, 5000, 375000, 50000, 425000, ?, ?)`,
    [id, over.status ?? 'placed', new Date().toISOString()],
  );
  const item = (product: number, name: string, qtyMilli: number, priceMinor: number, currency: string, lineTotal: number) =>
    run(
      `INSERT INTO online_order_items (id, order_id, product_id, name, qty_milli, price_minor, currency, line_total_lbp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id * 10 + product, id, product, name, qtyMilli, priceMinor, currency, lineTotal],
    );
  await item(towel, 'Towel', 2000, 75000, 'LBP', 150000);
  await item(usd, 'Box', 1000, 250, 'USD', 225000);
}

beforeAll(async () => {
  c = await startCtx();
  cashier = await c.login('cashier');
  manager = await c.login('manager');
  towel = c.seed.products.towel.id;
  usd = c.seed.products.usd.id;
  kg = c.seed.products.kg.id;
  hq = createServer((req, res) => {
    hqSeen.push({
      path: req.url ?? '',
      token: typeof req.headers['x-branch-token'] === 'string' ? req.headers['x-branch-token'] : undefined,
    });
    res.writeHead(hqAnswer.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(hqAnswer.status === 200 ? { stage: 'accepted' } : { code: 'ORDER_CANCELLED' }));
  });
  await new Promise<void>((r) => hq.listen(0, '127.0.0.1', r));
  const port = (hq.address() as AddressInfo).port;
  await run(
    `INSERT INTO hq_link (id, hq_url, branch_token, hq_branch_id, hq_branch_code, hq_branch_name, connected_at) VALUES (1, ?, 'branch-token-for-test', 1, 'T', 'Test', ?)`,
    [`http://127.0.0.1:${port}`, new Date().toISOString()],
  );
  await c.openRegister(cashier);
});
afterAll(async () => {
  await new Promise((r) => hq.close(r));
  await c.close();
});

describe('US-mk: the orders list', () => {
  it('only a manager or an admin sees or touches online orders', async () => {
    await placeOrder(501);
    for (const [method, path] of [
      ['get', '/online-orders'],
      ['get', '/online-orders/501'],
      ['post', '/online-orders/501/accept'],
      ['post', '/online-orders/501/pack'],
      ['post', '/online-orders/501/dispatch'],
      ['post', '/online-orders/501/deliver'],
      ['post', '/online-orders/501/fail'],
      ['post', '/online-orders/501/reject'],
    ] as const)
      expect((await c.http[method](`${api}${path}`).set(auth(cashier)).send({})).status, `${method} ${path}`).toBe(403);
    expect((await c.http.get(`${api}/online-orders`)).status).toBe(401);
  });

  it('lists the open orders with their state and what is to be paid, and shows one with its lines', async () => {
    const list = (await get('/online-orders')).body;
    expect(list.data.map((o: { id: number; state: string }) => [o.id, o.state])).toEqual([[501, 'new']]);
    expect(list.counts).toMatchObject({ new: 1, accepted: 0 });
    expect(list.data[0]).toMatchObject({ customerName: 'Rima Haddad', zone: 'Hamra', itemCount: 2, totalLbp: 425000, toPayLbp: 425000 });
    const one = (await get('/online-orders/501')).body;
    expect(one.lines.map((l: { name: string; qty: string }) => `${l.name} x${l.qty}`)).toEqual(['Towel x2', 'Box x1']);
    expect((await get('/online-orders/999')).status).toBe(404);
  });
});

describe('US-mk: accepting goes through HQ', () => {
  it('asks HQ with the branch token, then writes it down; asking again is fine', async () => {
    hqSeen = [];
    const res = await post('/online-orders/501/accept');
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('accepted');
    expect(hqSeen).toEqual([{ path: '/api/v1/sync/online-orders/501/accept', token: 'branch-token-for-test' }]);
    expect((await post('/online-orders/501/accept')).body.state).toBe('accepted');
    expect(hqSeen).toHaveLength(1); // not asked twice
    expect(await all('SELECT type FROM order_fulfilment WHERE order_id = 501')).toEqual([{ type: 'accepted' }]);
  });

  it('is refused (and nothing is written) when HQ says the customer cancelled, or when HQ cannot be reached', async () => {
    await placeOrder(502);
    hqAnswer = { status: 409 };
    const refused = await post('/online-orders/502/accept');
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('ORDER_CANCELLED');
    hqAnswer = { status: 200 };
    expect(await all('SELECT 1 FROM order_fulfilment WHERE order_id = 502')).toEqual([]);
    const port = (hq.address() as AddressInfo).port;
    await run('UPDATE hq_link SET hq_url = ?', ['http://127.0.0.1:9']);
    const down = await post('/online-orders/502/accept');
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('HQ_UNREACHABLE');
    await run('UPDATE hq_link SET hq_url = ?', [`http://127.0.0.1:${port}`]);
    expect((await post('/online-orders/502/accept')).status).toBe(200);
  });

  it('an order the customer already cancelled shows as cancelled and is never offered to HQ', async () => {
    await placeOrder(503, { status: 'cancelled' });
    hqSeen = [];
    expect((await get('/online-orders/503')).body).toMatchObject({ state: 'cancelled', cancelledByCustomer: true });
    const res = await post('/online-orders/503/accept');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ORDER_CANCELLED');
    expect(hqSeen).toEqual([]);
  });
});

describe('US-mk: packing', () => {
  it('refuses more than was ordered, a product that is not in the order, a part of a piece and an empty bag', async () => {
    const pack = (lines: { productId: number; qty: string }[]) => post('/online-orders/501/pack', { lines });
    expect((await pack([{ productId: towel, qty: '3' }])).body.code).toBe('MORE_THAN_ORDERED');
    expect((await pack([{ productId: kg, qty: '1' }])).body.code).toBe('NOT_IN_ORDER');
    expect((await pack([{ productId: towel, qty: '1.5' }])).body.code).toBe('WHOLE_QUANTITY_ONLY');
    expect(
      (
        await pack([
          { productId: towel, qty: '0' },
          { productId: usd, qty: '0' },
        ])
      ).body.code,
    ).toBe('NOTHING_PACKED');
    expect((await post('/online-orders/501/pack', { lines: [] })).status).toBe(400);
  });

  it('a short bag: only what was packed is charged, at the prices the customer was quoted, and the new total is said', async () => {
    const res = await post('/online-orders/501/pack', {
      lines: [
        { productId: towel, qty: '1' },
        { productId: usd, qty: '1' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('ready');
    // 1 towel 75,000 + the box 225,000 + delivery 50,000 = 350,000
    expect(res.body.toPayLbp).toBe(350000);
    expect(res.body.lines.map((l: { packedQty: string }) => l.packedQty)).toEqual(['1', '1']);
    expect((await post('/online-orders/501/pack', { lines: [{ productId: towel, qty: '1' }] })).body.code).toBe('ORDER_WRONG_STATE');
  });

  it('packing at a price changed since is still the locked price: the shop catalog price does not matter', async () => {
    await run('UPDATE products SET price_minor = 999000 WHERE id = ?', [towel]);
    await placeOrder(510);
    await post('/online-orders/510/accept');
    const res = await post('/online-orders/510/pack', {
      lines: [
        { productId: towel, qty: '2' },
        { productId: usd, qty: '1' },
      ],
    });
    expect(res.body.toPayLbp).toBe(425000); // the whole order at the quoted prices
    await run('UPDATE products SET price_minor = 75000 WHERE id = ?', [towel]);
  });
});

describe('US-mk: dispatch and delivery', () => {
  it('dispatch takes the goods off the shelf, once', async () => {
    const [towelBefore, usdBefore] = [await stockOf(towel), await stockOf(usd)];
    const res = await post('/online-orders/501/dispatch');
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('out_for_delivery');
    expect([await stockOf(towel), await stockOf(usd)]).toEqual([towelBefore - 1000, usdBefore - 1000]); // only what was packed
    expect((await post('/online-orders/501/dispatch')).body.code).toBe('ORDER_WRONG_STATE');
    expect([await stockOf(towel), await ledgerOf(towel)]).toEqual([towelBefore - 1000, towelBefore - 1000]); // the cache equals the ledger
  });

  it('delivered is a cash sale of what was packed at the quoted prices, in the open register, and the stock is not taken twice', async () => {
    const [towelBefore, usdBefore] = [await stockOf(towel), await stockOf(usd)];
    const expectedBefore = (await one<{ expected: number }>(
      `SELECT rb.expected FROM register_balances rb JOIN register_sessions s ON s.id = rb.session_id WHERE s.closed_at IS NULL AND rb.method = 'cash' AND rb.currency = 'LBP'`,
    ))!.expected;
    const res = await post('/online-orders/501/deliver');
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('delivered');
    expect(res.body.sale.id).toBeGreaterThan(0);

    const sale = (await one<{
      id: number;
      total_lbp: number;
      paid_lbp: number;
      rest_lbp: number;
      status: string;
      notes: string;
      subtotal_lbp: number;
      rate_lbp_per_usd: number;
      customer_id: number;
      idempotency_key: string;
    }>('SELECT * FROM sales WHERE id = ?', [res.body.sale.id]))!;
    expect(sale).toMatchObject({
      total_lbp: 350000,
      paid_lbp: 350000,
      rest_lbp: 0,
      status: 'paid',
      notes: 'Online order #501',
      rate_lbp_per_usd: 90000,
      customer_id: 1,
    });
    expect(sale.idempotency_key).toBe('online-order-501');
    const items = await all<{
      product_id: number | null;
      name_snap: string;
      qty_milli: number;
      unit_price_lbp: number;
      line_total_lbp: number;
    }>('SELECT product_id, name_snap, qty_milli, unit_price_lbp, line_total_lbp FROM sale_items WHERE sale_id = ? ORDER BY id', [sale.id]);
    expect(items.map((i) => [i.name_snap, i.qty_milli, i.line_total_lbp])).toEqual([
      [expect.stringMatching(/towel/i), 1000, 75000],
      [expect.any(String), 1000, 225000],
      ['Delivery fee', 1000, 50000],
    ]);
    expect(items[2]!.product_id).toBeNull(); // the fee has no product and no stock
    expect(await all('SELECT method, currency, amount FROM payments WHERE sale_id = ?', [sale.id])).toEqual([
      { method: 'cash', currency: 'LBP', amount: 350000 },
    ]);
    // the cash is in the drawer, and the goods were counted out once
    const expectedAfter = (await one<{ expected: number }>(
      `SELECT rb.expected FROM register_balances rb JOIN register_sessions s ON s.id = rb.session_id WHERE s.closed_at IS NULL AND rb.method = 'cash' AND rb.currency = 'LBP'`,
    ))!.expected;
    expect(expectedAfter - expectedBefore).toBe(350000);
    expect([await stockOf(towel), await stockOf(usd)]).toEqual([towelBefore, usdBefore]);
    expect([await ledgerOf(towel), await ledgerOf(usd)]).toEqual([towelBefore, usdBefore]);
    expect((await post('/online-orders/501/deliver')).body.code).toBe('ORDER_WRONG_STATE');
    expect(await all('SELECT id FROM sales WHERE notes = ?', ['Online order #501'])).toHaveLength(1);
  });

  it('a delivery that fails puts the goods back and makes no sale', async () => {
    await placeOrder(520);
    await post('/online-orders/520/accept');
    await post('/online-orders/520/pack', {
      lines: [
        { productId: towel, qty: '2' },
        { productId: usd, qty: '1' },
      ],
    });
    const before = [await stockOf(towel), await stockOf(usd)];
    const sales = (await one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n;
    await post('/online-orders/520/dispatch');
    expect(await stockOf(towel)).toBe(before[0]! - 2000);
    expect((await post('/online-orders/520/fail', { reason: 'x' })).status).toBe(400); // a reason of a few words is needed
    const res = await post('/online-orders/520/fail', { reason: 'Nobody answered the door' });
    expect(res.body).toMatchObject({ state: 'failed', reason: 'Nobody answered the door' });
    expect([await stockOf(towel), await stockOf(usd)]).toEqual(before);
    expect([await ledgerOf(towel), await ledgerOf(usd)]).toEqual(before);
    expect((await one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n).toBe(sales);
    expect((await post('/online-orders/520/fail', { reason: 'Nobody answered again' })).body.code).toBe('ORDER_WRONG_STATE');
    expect((await post('/online-orders/520/deliver')).body.code).toBe('ORDER_WRONG_STATE');
  });

  it('delivering with no open register changes nothing: the order stays out for delivery', async () => {
    const lone = await startCtx();
    try {
      const m = await lone.login('manager');
      const insert = (sql: string, p: (string | number)[]) => lone.app.database.run(sql, p);
      const t = lone.seed.products.towel.id;
      await insert(
        `INSERT INTO online_orders (id, customer_name, phone, zone_name, address, rate_lbp_per_usd, rounding_lbp, subtotal_lbp, fee_lbp, total_lbp, status, created_at) VALUES (1, 'A B', '03 111 222', 'Z', 'Some street', 90000, 5000, 75000, 0, 75000, 'placed', ?)`,
        [new Date().toISOString()],
      );
      await insert(
        `INSERT INTO online_order_items (id, order_id, product_id, name, qty_milli, price_minor, currency, line_total_lbp) VALUES (1, 1, ?, 'Towel', 1000, 75000, 'LBP', 75000)`,
        [t],
      );
      for (const [type, detail] of [
        ['accepted', null],
        ['ready', JSON.stringify({ lines: [{ productId: t, qtyMilli: 1000, lineTotalLbp: 75000 }], totalLbp: 75000 })],
        ['dispatched', null],
      ] as const)
        await insert('INSERT INTO order_fulfilment (order_id, type, detail, created_at) VALUES (1, ?, ?, ?)', [
          type,
          detail ?? '',
          new Date().toISOString(),
        ]);
      const before = (await lone.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n;
      const res = await lone.http.post(`${api}/online-orders/1/deliver`).set(auth(m)).send({});
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect((await lone.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n).toBe(before);
      expect((await lone.http.get(`${api}/online-orders/1`).set(auth(m))).body.state).toBe('out_for_delivery');
    } finally {
      await lone.close();
    }
  });
});

describe('US-mk: rejecting', () => {
  it('the shop can turn an order down before it leaves, with a reason; nothing came off the shelf; it cannot be reopened', async () => {
    const before = await stockOf(towel);
    const res = await post('/online-orders/502/reject', { reason: 'We are out of towels' });
    expect(res.body).toMatchObject({ state: 'cancelled', reason: 'We are out of towels', cancelledByCustomer: false });
    expect(await stockOf(towel)).toBe(before);
    expect((await post('/online-orders/502/pack', { lines: [{ productId: towel, qty: '1' }] })).status).toBe(409);
    expect((await post('/online-orders/502/accept')).status).toBe(409);
    expect((await post('/online-orders/502/reject', { reason: 'again again' })).status).toBe(409);
  });

  it('is not possible once the order has left', async () => {
    await placeOrder(530);
    await post('/online-orders/530/accept');
    await post('/online-orders/530/pack', { lines: [{ productId: towel, qty: '1' }] });
    await post('/online-orders/530/dispatch');
    expect((await post('/online-orders/530/reject', { reason: 'Too late for that' })).body.code).toBe('ORDER_WRONG_STATE');
    await post('/online-orders/530/fail', { reason: 'Customer changed their mind' });
  });
});

describe('US-mk: what the shop did goes up to HQ', () => {
  it('every step is one append-only line that HQ receives, and a step cannot be written twice or edited', async () => {
    await run('UPDATE sync_control SET capture = 1 WHERE id = 1');
    try {
      await placeOrder(540);
      await post('/online-orders/540/accept');
      await post('/online-orders/540/pack', { lines: [{ productId: towel, qty: '1' }] });
      const queued = await all<{ pk: number }>(`SELECT pk FROM sync_outbox WHERE tbl = 'order_fulfilment'`);
      expect(queued.length).toBeGreaterThanOrEqual(2);
    } finally {
      await run('UPDATE sync_control SET capture = 0 WHERE id = 1');
    }
    await expect(run('UPDATE order_fulfilment SET type = ?', ['delivered'])).rejects.toThrow(/append-only/);
    await expect(run('DELETE FROM order_fulfilment')).rejects.toThrow(/append-only/);
    const twice = await run(`INSERT INTO order_fulfilment (order_id, type, created_at) VALUES (540, 'accepted', 'x')`).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isUniqueViolation(twice)).toBe(true);
  });

  it('every action is audited', async () => {
    const actions = (
      await all<{ action: string }>(`SELECT DISTINCT action FROM audit_log WHERE action LIKE 'online-order.%' OR action = 'sale.online'`)
    ).map((a) => a.action);
    expect(actions.sort()).toEqual([
      'online-order.accepted',
      'online-order.delivered',
      'online-order.dispatched',
      'online-order.failed',
      'online-order.ready',
      'online-order.rejected',
      'sale.online',
    ]);
  });
});

describe('US-mk: drivers and runs (P9c)', () => {
  const ready = async (id: number) => {
    await placeOrder(id);
    await post(`/online-orders/${id}/accept`);
    await post(`/online-orders/${id}/pack`, {
      lines: [
        { productId: towel, qty: '2' },
        { productId: usd, qty: '1' },
      ],
    });
  };
  it('lists the shop’s drivers (HQ’s list) and sends orders out as one run with a driver the shop has', async () => {
    await run(`INSERT INTO drivers (id, name, active) VALUES (1, 'Karim Driver', 1), (2, 'Off Driver', 0)`);
    expect((await get('/drivers')).body.data).toEqual([
      { id: 1, name: 'Karim Driver', active: true, ordersOut: 0 },
      { id: 2, name: 'Off Driver', active: false, ordersOut: 0 },
    ]);
    await ready(601);
    await ready(602);
    expect((await post('/online-orders/runs', { orderIds: [601, 602], driverId: 2 })).body.code).toBe('DRIVER_UNKNOWN'); // switched off
    expect((await post('/online-orders/runs', { orderIds: [601, 602], driverId: 99 })).body.code).toBe('DRIVER_UNKNOWN');
    expect((await get('/online-orders/601')).body.state).toBe('ready'); // nothing left
    const before = await stockOf(towel);
    const res = await post('/online-orders/runs', { orderIds: [601, 602], driverId: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.orders.map((o: { state: string; driver: { name: string } }) => [o.state, o.driver.name])).toEqual([
      ['out_for_delivery', 'Karim Driver'],
      ['out_for_delivery', 'Karim Driver'],
    ]);
    expect(await stockOf(towel)).toBe(before - 4000);
    expect((await get('/drivers')).body.data[0].ordersOut).toBe(2);
    // the dispatch step carries the driver and the run up to HQ
    const step = await one<{ detail: string }>(`SELECT detail FROM order_fulfilment WHERE order_id = 601 AND type = 'dispatched'`);
    expect(JSON.parse(step!.detail)).toEqual({ driverId: 1, runId: res.body.runId });
    expect((await post('/online-orders/runs', { orderIds: [601], driverId: 1 })).body.code).toBe('ORDER_WRONG_STATE'); // an order goes out once
  });

  it('what the driver reported is shown, moves nothing, and the manager settles with the cash counted: a shortage is written down', async () => {
    await run(
      `INSERT INTO driver_reports (id, order_id, driver_id, outcome, cash_lbp, reason, created_at) VALUES (1, 601, 1, 'delivered', 425000, NULL, ?)`,
      [new Date().toISOString()],
    );
    await run(
      `INSERT INTO driver_reports (id, order_id, driver_id, outcome, cash_lbp, reason, created_at) VALUES (2, 602, 1, 'failed', 0, 'Nobody home', ?)`,
      [new Date().toISOString()],
    );
    const sales = (await one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n;
    expect((await get('/online-orders/601')).body.driverReport).toMatchObject({ outcome: 'delivered', cashLbp: 425000 });
    expect((await get('/online-orders/602')).body.driverReport).toMatchObject({ outcome: 'failed', reason: 'Nobody home' });
    expect((await one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n).toBe(sales);
    const bad = await post('/online-orders/601/deliver', { cashCountedLbp: -5 });
    expect(bad.status).toBe(400);
    const done = await post('/online-orders/601/deliver', { cashCountedLbp: 420000 });
    expect(done.body).toMatchObject({ state: 'delivered', cashCountedLbp: 420000, cashVarianceLbp: -5000 });
    expect((await post('/online-orders/602/fail', { reason: 'Nobody home' })).body.state).toBe('failed');
    const runs = (await get('/online-orders/runs')).body.data;
    const mine = runs.find((r: { orders: { id: number }[] }) => r.orders.some((o) => o.id === 601));
    expect(mine).toMatchObject({ driver: 'Karim Driver', closed: true, dueLbp: 425000, countedLbp: 420000, varianceLbp: -5000 });
    expect((await get('/drivers')).body.data[0].ordersOut).toBe(0);
    const detail = await one<{ detail: string }>(`SELECT detail FROM order_fulfilment WHERE order_id = 601 AND type = 'delivered'`);
    expect(JSON.parse(detail!.detail)).toMatchObject({ cashCountedLbp: 420000, varianceLbp: -5000 });
  });

  it('only a manager sees drivers and runs', async () => {
    for (const path of ['/drivers', '/online-orders/runs']) expect((await c.http.get(`${api}${path}`).set(auth(cashier))).status).toBe(403);
    expect(
      (
        await c.http
          .post(`${api}/online-orders/runs`)
          .set(auth(cashier))
          .send({ orderIds: [1] })
      ).status,
    ).toBe(403);
  });
});
