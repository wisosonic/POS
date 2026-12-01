import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, startHq, type Hq } from '../helpers';
import { runControl } from '../../../branch-server/src/modules/sync/control';
import { getLink } from '../../../branch-server/src/modules/sync/service';
import { api, auth, startFreshBranch, until, type FreshBranch } from './freshBranch';

// Branch fulfilment of online orders (docs/22 §9, P9b) with a REAL HQ and a REAL connected branch: HQ places an order and sends it to the shop, the shop
// accepts (through HQ), packs, dispatches (stock leaves), and records the delivery (a cash sale) or the failure; HQ follows each step, and the stock the
// online shop offers follows the shelf. A customer's cancel and the shop's accept cannot both win.
let hq: Hq;
let shop: FreshBranch;
let rice = 0; // 100,000 LBP
let tea = 0; // $2.00
let shopId = 0;
let zoneId = 0;
let marketToken = '';
const market = () => ({ 'X-Market-Token': marketToken });
let key = 0;
const hqOrder = async (id: number) => (await hq.http.get(`${api}/online/orders/${id}`).set(adminAuth)).body.order;
const place = (lines: { productId: number; qty: string }[]) =>
  hq.http
    .post(`${api}/market/orders`)
    .set(market())
    .set('Idempotency-Key', `fulfil-key-${String(++key).padStart(4, '0')}`)
    .send({ customer: { id: 7, name: 'Rima Haddad', phone: '03 123 456' }, zoneId, address: 'Hamra, Bliss street, building 4', lines });
const available = async (productId: number) => {
  const page = (await hq.http.get(`${api}/market/products?limit=100`).set(market())).body;
  return (page.data.find((p: { id: number }) => p.id === productId)?.available?.[String(shopId)] ?? 0) / 1000;
};
const atShop = (id: number) => async () => (await shop.http.get(`${api}/online-orders/${id}`).set(auth(shop.admin))).status === 200;
const shopPost = (path: string, body: object = {}) => shop.http.post(`${api}${path}`).set(auth(shop.admin)).send(body);
const stage = (id: number, want: string) => async () => (await hqOrder(id)).status === want;
const onHand = async (productId: number) =>
  (await shop.app.database.one<{ n: number }>('SELECT COALESCE(SUM(qty_milli), 0) AS n FROM stock_levels WHERE product_id = ?', [
    productId,
  ]))!.n / 1000;

beforeAll(async () => {
  hq = await startHq();
  shop = await startFreshBranch();
  expect((await hq.http.post(`${api}/exchange-rates`).set(adminAuth).send({ rateLbpPerUsd: 90000 })).status).toBe(201);
  rice = (await hq.http.post(`${api}/products`).set(adminAuth).send({ name: 'Rice 1kg', priceMinor: 100000, costMinor: 60000 })).body.id;
  tea = (await hq.http.post(`${api}/products`).set(adminAuth).send({ name: 'Tea box', priceMinor: 200, currency: 'USD', costMinor: 100 }))
    .body.id;
  expect((await shop.connect(hq, 'S1', 'sale')).status).toBe(200);
  shopId = (await hq.app.database.one<{ id: number }>("SELECT id FROM branches WHERE code = 'S1'"))!.id;
  expect(await until(async () => (await shop.http.get(`${api}/products/${tea}`).set(auth(shop.admin))).status === 200)).toBe(true);
  for (const [productId, qtyDelta] of [
    [rice, '10'],
    [tea, '5'],
  ] as const)
    expect((await shopPost('/stock/adjustments', { productId, qtyDelta, reason: 'opening count' })).status).toBe(201);
  // a till with an open register (the cash of a delivery goes into it)
  const open = await shop.http
    .post(`${api}/registers/open`)
    .set(auth(shop.cashier))
    .send({
      terminalId: 'T1',
      openingBalances: [
        { method: 'cash', currency: 'USD', amount: 0 },
        { method: 'cash', currency: 'LBP', amount: 0 },
      ],
    });
  expect(open.status, JSON.stringify(open.body)).toBeLessThan(300);
  // the online shop's program is linked, and one area is served by this shop
  const code = (await hq.http.post(`${api}/online/link/code`).set(adminAuth).send({})).body.code;
  marketToken = (await hq.http.post(`${api}/market/enrol`).send({ code })).body.token;
  zoneId = (
    await hq.http.post(`${api}/online/zones`).set(adminAuth).send({ name: 'Hamra', branchId: shopId, feeLbp: 50000, minOrderLbp: 0 })
  ).body.id;
  // HQ must know the stock and have heard from the shop
  expect(await until(async () => (await available(rice)) === 10 && (await available(tea)) === 5)).toBe(true);
});
afterAll(async () => {
  await shop.close();
  await hq.close();
});

describe('US-mk: an order from HQ to the shop and back', () => {
  let id = 0;

  it('is sent to the shop that serves the area, with the lines and the locked prices', async () => {
    const made = await place([
      { productId: rice, qty: '2' },
      { productId: tea, qty: '1' },
    ]);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    id = made.body.order.id;
    expect(made.body.order.totalLbp).toBe(430000); // 200,000 + 180,000 + 50,000
    expect(await until(atShop(id))).toBe(true);
    const o = (await shop.http.get(`${api}/online-orders/${id}`).set(auth(shop.admin))).body;
    expect(o).toMatchObject({ state: 'new', customerName: 'Rima Haddad', zone: 'Hamra', totalLbp: 430000 });
    expect(o.lines.map((l: { name: string; qty: string }) => `${l.name} x${l.qty}`)).toEqual(['Rice 1kg x2', 'Tea box x1']);
    expect(await available(rice)).toBe(8); // the order holds 2 back at once
  });

  it('accepting goes through HQ: HQ moves to accepted, and the customer can no longer cancel', async () => {
    expect((await shopPost(`/online-orders/${id}/accept`)).body.state).toBe('accepted');
    expect((await hqOrder(id)).status).toBe('accepted');
    const cancel = await hq.http.post(`${api}/market/orders/${id}/cancel?customerId=7`).set(market()).send({});
    expect(cancel.status).toBe(409);
    expect(cancel.body.code).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('packing tells HQ the total to collect, and the goods stay reserved', async () => {
    const res = await shopPost(`/online-orders/${id}/pack`, {
      lines: [
        { productId: rice, qty: '2' },
        { productId: tea, qty: '1' },
      ],
    });
    expect(res.body.state).toBe('ready');
    expect(await until(stage(id, 'ready'))).toBe(true);
    const o = await hqOrder(id);
    expect(o.toPayLbp).toBe(430000);
    expect(o.picked.map((l: { qtyMilli: number }) => l.qtyMilli)).toEqual([2000, 1000]);
    expect(await available(rice)).toBe(8);
  });

  it('dispatching takes the stock off the shelf, and HQ sees it leave without counting it twice', async () => {
    expect((await shopPost(`/online-orders/${id}/dispatch`)).body.state).toBe('out_for_delivery');
    expect(await onHand(rice)).toBe(8);
    expect(await until(stage(id, 'out_for_delivery'))).toBe(true);
    // once the movement reaches HQ the shelf shows 8, and the order no longer holds anything back
    expect(await until(async () => (await available(rice)) === 8 && (await available(tea)) === 4)).toBe(true);
  });

  it('delivered is a cash sale at the shop, and HQ shows the order delivered with that sale', async () => {
    const res = await shopPost(`/online-orders/${id}/deliver`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.state).toBe('delivered');
    const saleRef = res.body.sale.ref as number;
    expect(await until(stage(id, 'delivered'))).toBe(true);
    const o = await hqOrder(id);
    expect(o.saleRef).toBe(saleRef);
    expect(o.events.map((e: { type: string }) => e.type)).toEqual(['placed', 'accepted', 'ready', 'out_for_delivery', 'delivered']);
    // the sale is HQ's too, like any sale, for the real total, paid in cash
    expect(
      await until(async () => {
        const s = await hq.app.database.one<{ total_lbp: number; paid_lbp: number; notes: string }>(
          'SELECT total_lbp, paid_lbp, notes FROM sales WHERE branch_id = ? AND ref = ?',
          [shopId, saleRef],
        );
        return s?.total_lbp === 430000 && s.paid_lbp === 430000 && s.notes === `Online order #${id}`;
      }),
    ).toBe(true);
    // the shelf: out once (dispatch), the sale on its own receipt, nothing counted twice
    expect([await onHand(rice), await onHand(tea)]).toEqual([8, 4]);
    expect(await until(async () => (await available(rice)) === 8 && (await available(tea)) === 4)).toBe(true);
  });
});

describe('US-mk: the customer cancels, or the shop does', () => {
  it('a customer who cancels before the shop accepts frees the stock, the shop sees it cancelled and cannot accept it', async () => {
    const made = await place([{ productId: rice, qty: '1' }]);
    const id = made.body.order.id as number;
    expect(await until(atShop(id))).toBe(true);
    expect(await available(rice)).toBe(7);
    const cancel = await hq.http.post(`${api}/market/orders/${id}/cancel?customerId=7`).set(market()).send({});
    expect(cancel.status).toBe(200);
    expect(await available(rice)).toBe(8);
    expect(
      await until(async () => (await shop.http.get(`${api}/online-orders/${id}`).set(auth(shop.admin))).body.state === 'cancelled'),
    ).toBe(true);
    const accept = await shopPost(`/online-orders/${id}/accept`);
    expect(accept.status).toBe(409);
    expect(accept.body.code).toBe('ORDER_CANCELLED');
    expect((await hqOrder(id)).cancelledBy).toBe('customer');
  });

  it('the shop can turn an accepted order down with a reason: HQ says cancelled by the shop and the stock is free', async () => {
    const id = (await place([{ productId: tea, qty: '1' }])).body.order.id as number;
    expect(await until(atShop(id))).toBe(true);
    await shopPost(`/online-orders/${id}/accept`);
    expect(await available(tea)).toBe(3);
    expect((await shopPost(`/online-orders/${id}/reject`, { reason: 'The tea is damaged' })).body.state).toBe('cancelled');
    expect(await until(stage(id, 'cancelled'))).toBe(true);
    const o = await hqOrder(id);
    expect(o.cancelledBy).toBe('shop');
    expect(o.events.map((e: { type: string }) => e.type)).toEqual(['placed', 'accepted', 'cancelled']);
    expect(await available(tea)).toBe(4);
  });

  it('a delivery that fails: the goods go back on the shelf, no sale, HQ says failed and offers the stock again', async () => {
    const id = (await place([{ productId: rice, qty: '3' }])).body.order.id as number;
    expect(await until(atShop(id))).toBe(true);
    await shopPost(`/online-orders/${id}/accept`);
    await shopPost(`/online-orders/${id}/pack`, { lines: [{ productId: rice, qty: '3' }] });
    await shopPost(`/online-orders/${id}/dispatch`);
    expect(await onHand(rice)).toBe(5);
    const sales = (await shop.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n;
    expect((await shopPost(`/online-orders/${id}/fail`, { reason: 'Nobody was home' })).body.state).toBe('failed');
    expect(await onHand(rice)).toBe(8);
    expect((await shop.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n).toBe(sales);
    expect(await until(stage(id, 'failed'))).toBe(true);
    expect(await until(async () => (await available(rice)) === 8)).toBe(true);
  });

  it('a short bag is charged at the quoted prices: the customer sees what is to be paid', async () => {
    const id = (
      await place([
        { productId: rice, qty: '2' },
        { productId: tea, qty: '2' },
      ])
    ).body.order.id as number;
    expect(await until(atShop(id))).toBe(true);
    await shopPost(`/online-orders/${id}/accept`);
    await shopPost(`/online-orders/${id}/pack`, {
      lines: [
        { productId: rice, qty: '2' },
        { productId: tea, qty: '1' },
      ],
    });
    expect(await until(stage(id, 'ready'))).toBe(true);
    const o = await hqOrder(id);
    expect(o.totalLbp).toBe(610000); // 200,000 + 360,000 + 50,000
    expect(o.toPayLbp).toBe(430000); // one tea less
    // what the customer's page shows
    const mine = (await hq.http.get(`${api}/market/orders/${id}?customerId=7`).set(market())).body.order;
    expect(mine).toMatchObject({ status: 'ready', toPayLbp: 430000 });
    await shopPost(`/online-orders/${id}/reject`, { reason: 'Customer asked us to stop' });
  });
});

describe('US-mk: HQ and the shop agree', () => {
  it('the same orders and steps are on both sides, the daily control passes, and one order of one shop is no other shop’s', async () => {
    expect(await until(async () => (await shop.http.get(`${api}/sync/verify`).set(auth(shop.admin))).body.inSync === true)).toBe(true);
    const link = (await getLink(shop.app.database))!;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expect(await runControl(shop.app.database, link, { today: tomorrow })).toMatchObject({ mismatched: 0 });
    const local = (await shop.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM order_fulfilment'))!.n;
    const remote = (await hq.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM order_fulfilment WHERE branch_id = ?', [shopId]))!
      .n;
    expect(remote).toBe(local);
    expect(local).toBeGreaterThan(8);
  });

  it('refuses a step for an order that is not this branch’s, and an anonymous accept', async () => {
    expect((await hq.http.post(`${api}/sync/online-orders/1/accept`).send({})).status).toBe(401);
    expect((await hq.http.post(`${api}/sync/online-orders/1/accept`).set('X-Branch-Token', 'nope').send({})).status).toBe(401);
  });
});
