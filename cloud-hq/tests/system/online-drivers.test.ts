import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, startHq, type Hq } from '../helpers';
import { api, auth, startFreshBranch, until, type FreshBranch } from './freshBranch';

// Drivers and delivery runs (docs/22 §10, P9c) with a REAL HQ and a REAL connected branch: an admin makes an HR employee a driver for a shop, the shop's
// manager sends orders out together in one run with that driver, the driver (on his phone, at HQ) reports how each ended, and the manager settles at the
// shop: the cash counted (a difference is written down), the sale, or the failure. A driver's word never moves stock or money by itself.
let hq: Hq;
let shop: FreshBranch;
let rice = 0; // 100,000 LBP
let shopId = 0;
let zoneId = 0;
let marketToken = '';
let driverId = 0;
let driverToken = '';
let otherToken = ''; // an employee who is not a driver
let key = 0;
const PASSWORD = 'a-long-first-password';
const OWN = 'my-own-long-password-1';
const market = () => ({ 'X-Market-Token': marketToken });
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const place = (qty: string) =>
  hq.http
    .post(`${api}/market/orders`)
    .set(market())
    .set('Idempotency-Key', `driver-key-${String(++key).padStart(4, '0')}`)
    .send({
      customer: { id: 7, name: 'Rima Haddad', phone: '03 123 456' },
      zoneId,
      address: 'Hamra, Bliss street, building 4',
      lines: [{ productId: rice, qty }],
    });
const hqOrder = async (id: number) => (await hq.http.get(`${api}/online/orders/${id}`).set(adminAuth)).body.order;
const atShop = (id: number) => async () => (await shop.http.get(`${api}/online-orders/${id}`).set(auth(shop.admin))).status === 200;
const shopGet = async (path: string) => (await shop.http.get(`${api}${path}`).set(auth(shop.admin))).body;
const shopPost = (path: string, body: object = {}) => shop.http.post(`${api}${path}`).set(auth(shop.admin)).send(body);
const stage = (id: number, want: string) => async () => (await hqOrder(id)).status === want;
const onHand = async () =>
  (await shop.app.database.one<{ n: number }>('SELECT COALESCE(SUM(qty_milli), 0) AS n FROM stock_levels WHERE product_id = ?', [rice]))!
    .n / 1000;
const ready = async (qty: string) => {
  const made = await place(qty);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const id = made.body.order.id as number;
  expect(await until(atShop(id))).toBe(true);
  await shopPost(`/online-orders/${id}/accept`);
  expect((await shopPost(`/online-orders/${id}/pack`, { lines: [{ productId: rice, qty }] })).body.state).toBe('ready');
  return id;
};
const employeeAccount = async (code: string, name: string, username: string) => {
  const id = (
    await hq.http
      .post(`${api}/employees`)
      .set(adminAuth)
      .send({ code, name, branchIds: [shopId] })
  ).body.id as number;
  expect((await hq.http.post(`${api}/employees/${id}/account`).set(adminAuth).send({ username, password: PASSWORD })).status).toBe(201);
  let token = (await hq.http.post(`${api}/auth/login`).send({ username, password: PASSWORD })).body.token as string;
  expect((await hq.http.post(`${api}/auth/password`).set(bearer(token)).send({ current: PASSWORD, password: OWN })).status).toBe(200);
  token = (await hq.http.post(`${api}/auth/login`).send({ username, password: OWN })).body.token as string;
  return { id, token };
};

beforeAll(async () => {
  hq = await startHq();
  shop = await startFreshBranch();
  expect((await hq.http.post(`${api}/exchange-rates`).set(adminAuth).send({ rateLbpPerUsd: 90000 })).status).toBe(201);
  rice = (await hq.http.post(`${api}/products`).set(adminAuth).send({ name: 'Rice 1kg', priceMinor: 100000, costMinor: 60000 })).body.id;
  expect((await shop.connect(hq, 'S1', 'sale')).status).toBe(200);
  shopId = (await hq.app.database.one<{ id: number }>("SELECT id FROM branches WHERE code = 'S1'"))!.id;
  expect(await until(async () => (await shop.http.get(`${api}/products/${rice}`).set(auth(shop.admin))).status === 200)).toBe(true);
  expect((await shopPost('/stock/adjustments', { productId: rice, qtyDelta: '30', reason: 'opening count' })).status).toBe(201);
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
  expect(open.status).toBeLessThan(300);
  const code = (await hq.http.post(`${api}/online/link/code`).set(adminAuth).send({})).body.code;
  marketToken = (await hq.http.post(`${api}/market/enrol`).send({ code })).body.token;
  zoneId = (
    await hq.http.post(`${api}/online/zones`).set(adminAuth).send({ name: 'Hamra', branchId: shopId, feeLbp: 50000, minOrderLbp: 0 })
  ).body.id;
  expect(
    await until(
      async () =>
        (await hq.http.get(`${api}/market/products?limit=50`).set(market())).body.data?.[0]?.available?.[String(shopId)] === 30000,
    ),
  ).toBe(true);
});
afterAll(async () => {
  await shop.close();
  await hq.close();
});

describe('US-mk: making a driver', () => {
  it('an admin makes an HR employee a driver for a shop; the shop gets the driver; a driver is made once, for a real employee, for a shop branch', async () => {
    const d = await employeeAccount('DRV1', 'Karim Driver', 'karim');
    driverToken = d.token;
    const other = await employeeAccount('OFF1', 'Office Person', 'office');
    otherToken = other.token;
    const made = await hq.http.post(`${api}/online/drivers`).set(adminAuth).send({ employeeId: d.id, branchId: shopId });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    driverId = made.body.id;
    expect(made.body).toMatchObject({ name: 'Karim Driver', branchName: 'S1', active: true, onTheRoad: 0 });
    expect((await hq.http.post(`${api}/online/drivers`).set(adminAuth).send({ employeeId: d.id, branchId: shopId })).body.code).toBe(
      'ALREADY_A_DRIVER',
    );
    expect((await hq.http.post(`${api}/online/drivers`).set(adminAuth).send({ employeeId: 99999, branchId: shopId })).status).toBe(404);
    expect(await until(async () => (await shopGet('/drivers')).data?.length === 1)).toBe(true);
    expect((await shopGet('/drivers')).data[0]).toMatchObject({ id: driverId, name: 'Karim Driver', active: true, ordersOut: 0 });
  });

  it('only an admin makes or switches a driver; anyone signed in may read the list', async () => {
    const viewer = (
      await hq.http.post(`${api}/users`).set(adminAuth).send({ username: 'view1', name: 'View', role: 'viewer', password: PASSWORD })
    ).status;
    expect(viewer).toBe(201);
    const token = (await hq.http.post(`${api}/auth/login`).send({ username: 'view1', password: PASSWORD })).body.token as string;
    await hq.http.post(`${api}/auth/password`).set(bearer(token)).send({ current: PASSWORD, password: OWN });
    const t2 = (await hq.http.post(`${api}/auth/login`).send({ username: 'view1', password: OWN })).body.token as string;
    expect((await hq.http.get(`${api}/online/drivers`).set(bearer(t2))).status).toBe(200);
    expect((await hq.http.post(`${api}/online/drivers`).set(bearer(t2)).send({ employeeId: 1, branchId: shopId })).status).toBe(403);
    expect((await hq.http.patch(`${api}/online/drivers/${driverId}`).set(bearer(t2)).send({ active: false })).status).toBe(403);
  });
});

describe('US-mk: a run, the driver’s report and the shop’s settlement', () => {
  let a = 0;
  let b = 0;
  let c = 0;

  it('orders sent out together are one run with one driver; HQ knows who has them; the stock left once', async () => {
    [a, b, c] = [await ready('2'), await ready('1'), await ready('1')];
    const before = await onHand();
    const run = await shopPost('/online-orders/runs', { orderIds: [a, b], driverId });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body.orders.map((o: { state: string }) => o.state)).toEqual(['out_for_delivery', 'out_for_delivery']);
    expect(await onHand()).toBe(before - 3);
    expect(run.body.orders[0]).toMatchObject({ driver: { name: 'Karim Driver' }, runId: run.body.runId });
    expect(await until(stage(a, 'out_for_delivery') && stage(b, 'out_for_delivery'))).toBe(true);
    expect(await until(async () => (await hqOrder(b)).driver?.name === 'Karim Driver')).toBe(true);
    expect((await hqOrder(a)).runId).toBe(run.body.runId);
    // one that goes out with nobody named is still possible: the manager records the outcome themselves
    expect((await shopPost(`/online-orders/${c}/dispatch`, {})).body.state).toBe('out_for_delivery');
    expect((await shopGet('/drivers')).data[0].ordersOut).toBe(2);
    // a run needs every order to be ready, and a driver of this shop
    const d = await ready('1');
    expect((await shopPost('/online-orders/runs', { orderIds: [d, a], driverId })).body.code).toBe('ORDER_WRONG_STATE');
    expect((await shopPost('/online-orders/runs', { orderIds: [d], driverId: 424242 })).body.code).toBe('DRIVER_UNKNOWN');
    expect((await shopGet(`/online-orders/${d}`)).state).toBe('ready'); // nothing left
    expect((await shopPost(`/online-orders/${d}/reject`, { reason: 'Customer changed mind' })).body.state).toBe('cancelled');
  });

  it('the driver sees only what is out with him, with the address, the phone and what to collect', async () => {
    const mine = (await hq.http.get(`${api}/driver/orders`).set(bearer(driverToken))).body;
    expect(mine.driver.name).toBe('Karim Driver');
    expect(mine.data.map((o: { id: number }) => o.id)).toEqual([a, b]); // not the order sent out with nobody named
    expect(mine.data[0]).toMatchObject({ customerName: 'Rima Haddad', zone: 'Hamra', toCollectLbp: 250000, report: null });
    expect(mine.data[0].address).toContain('Bliss street');
    expect((await hq.http.get(`${api}/driver/me`).set(bearer(driverToken))).body.isDriver).toBe(true);
    expect((await hq.http.get(`${api}/driver/me`).set(bearer(otherToken))).body.isDriver).toBe(false);
    expect((await hq.http.get(`${api}/driver/orders`).set(bearer(otherToken))).body.code).toBe('NOT_A_DRIVER');
    expect((await hq.http.get(`${api}/driver/orders`).set(adminAuth)).status).toBeGreaterThanOrEqual(401);
    expect((await hq.http.get(`${api}/driver/orders`)).status).toBe(401);
  });

  it('a driver reports once, only on his own orders, and the report moves no stock and no money', async () => {
    const stockBefore = await onHand();
    const sales = (await shop.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n;
    const report = (id: number, body: object, token = driverToken) =>
      hq.http.post(`${api}/driver/orders/${id}/report`).set(bearer(token)).send(body);
    expect((await report(c, { outcome: 'delivered', cashLbp: 1 })).status).toBe(404); // not his order
    expect((await report(a, { outcome: 'delivered' })).status).toBe(400); // cash is needed
    expect((await report(b, { outcome: 'failed' })).status).toBe(400); // a reason is needed
    expect((await report(a, { outcome: 'delivered', cashLbp: 250000 }, otherToken)).status).toBe(403);
    expect((await report(a, { outcome: 'delivered', cashLbp: 250000 })).status).toBe(200);
    expect((await report(a, { outcome: 'delivered', cashLbp: 1 })).body.code).toBe('ALREADY_REPORTED');
    expect((await report(b, { outcome: 'failed', reason: 'Nobody was home' })).status).toBe(200);
    expect(await until(async () => (await shopGet(`/online-orders/${b}`)).driverReport !== null)).toBe(true);
    expect((await shopGet(`/online-orders/${a}`)).driverReport).toMatchObject({ outcome: 'delivered', cashLbp: 250000 });
    expect((await shopGet(`/online-orders/${b}`)).driverReport).toMatchObject({ outcome: 'failed', reason: 'Nobody was home' });
    expect((await shopGet(`/online-orders/${a}`)).state).toBe('out_for_delivery'); // only the manager settles
    expect(await onHand()).toBe(stockBefore);
    expect((await shop.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n).toBe(sales);
    const mine = (await hq.http.get(`${api}/driver/orders`).set(bearer(driverToken))).body.data;
    expect(mine.map((o: { report: unknown }) => !!o.report)).toEqual([true, true]);
  });

  it('the manager settles: cash counted against what was due (a shortage is written down), the sale, or the failure', async () => {
    const delivered = await shopPost(`/online-orders/${a}/deliver`, { cashCountedLbp: 245000 });
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);
    expect(delivered.body).toMatchObject({ state: 'delivered', cashCountedLbp: 245000, cashVarianceLbp: -5000 });
    const stockBefore = await onHand();
    expect((await shopPost(`/online-orders/${b}/fail`, { reason: 'Nobody was home' })).body.state).toBe('failed');
    expect(await onHand()).toBe(stockBefore + 1);
    expect((await shopPost(`/online-orders/${c}/deliver`, {})).body).toMatchObject({
      state: 'delivered',
      cashCountedLbp: 150000,
      cashVarianceLbp: 0,
    }); // no count typed: as due
    expect(await until(stage(a, 'delivered') && stage(b, 'failed'))).toBe(true);
    expect(await until(async () => (await hqOrder(a)).cashVarianceLbp === -5000)).toBe(true);
    expect(await hqOrder(a)).toMatchObject({ cashCountedLbp: 245000, driverReport: { outcome: 'delivered', cashLbp: 250000 } });
    // the run shows who took what, what was due and what was counted
    const runs = (await shopGet('/online-orders/runs')).data as {
      orders: { id: number }[];
      closed: boolean;
      dueLbp: number;
      countedLbp: number;
      varianceLbp: number;
      driver: string;
    }[];
    const run = runs.find((r) => r.orders.some((o) => o.id === a))!;
    expect(run).toMatchObject({ driver: 'Karim Driver', closed: true, dueLbp: 250000, countedLbp: 245000, varianceLbp: -5000 });
    expect(run.orders.map((o) => o.id)).toEqual([a, b]);
    // the driver's list: nothing left to do, and both reports remain visible for two days
    const mine = (await hq.http.get(`${api}/driver/orders`).set(bearer(driverToken))).body.data;
    expect(mine).toHaveLength(2);
    expect((await shopGet('/drivers')).data[0].ordersOut).toBe(0);
  });

  it('a driver switched off cannot take a run, and HQ and the shop agree on every step', async () => {
    const off = await hq.http.patch(`${api}/online/drivers/${driverId}`).set(adminAuth).send({ active: false });
    expect(off.body.active).toBe(false);
    expect(await until(async () => (await shopGet('/drivers')).data[0].active === false)).toBe(true);
    const id = await ready('1');
    expect((await shopPost('/online-orders/runs', { orderIds: [id], driverId })).body.code).toBe('DRIVER_UNKNOWN');
    expect((await hq.http.get(`${api}/driver/orders`).set(bearer(driverToken))).body.code).toBe('NOT_A_DRIVER');
    await shopPost(`/online-orders/${id}/reject`, { reason: 'Test finished here' });
    expect(await until(async () => (await shop.http.get(`${api}/sync/verify`).set(auth(shop.admin))).body.inSync === true)).toBe(true);
    const audit = JSON.stringify(await hq.app.database.all('SELECT * FROM hq_audit'));
    expect(audit).not.toContain('Bliss street');
    expect(audit).not.toContain('03 123 456');
    expect(audit).toContain('driver.report');
  });
});

describe('US-mk: the online shop report (P9d)', () => {
  it('counts what the shop did in a period by shop, area and driver, with the cash shortage, and carries no customer detail', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const rep = (await hq.http.get(`${api}/online/reports?from=${day}&to=${day}`).set(adminAuth)).body;
    expect(rep.totals).toMatchObject({
      placed: 5,
      delivered: 2,
      failed: 1,
      cancelled: 2,
      cancelledByShop: 2,
      cancelledByCustomer: 0,
      open: 0,
      salesLbp: 400000,
      averageOrderLbp: 200000,
      cashVarianceLbp: -5000,
      fillPercent: 100,
    });
    expect(rep.totals.averageMinutesToDeliver).toBeGreaterThanOrEqual(0);
    expect(rep.byBranch).toEqual([
      expect.objectContaining({ name: 'S1', placed: 5, delivered: 2, failed: 1, cancelled: 2, salesLbp: 400000 }),
    ]);
    expect(rep.byZone).toEqual([expect.objectContaining({ name: 'Hamra', placed: 5 })]);
    expect(rep.byDriver).toEqual([{ name: 'Karim Driver', delivered: 1, failed: 1, cashCountedLbp: 245000, cashVarianceLbp: -5000 }]);
    expect(JSON.stringify(rep)).not.toMatch(/Rima|Bliss|03 123/);
    // another period is empty; a bad one is refused; a viewer may read it
    const old = (await hq.http.get(`${api}/online/reports?from=2020-01-01&to=2020-01-31`).set(adminAuth)).body;
    expect(old.totals).toMatchObject({ placed: 0, delivered: 0, averageMinutesToDeliver: null, fillPercent: null });
    expect((await hq.http.get(`${api}/online/reports?from=2026-12-05&to=2026-12-01`).set(adminAuth)).status).toBe(400);
    expect((await hq.http.get(`${api}/online/reports?from=bad&to=bad`).set(adminAuth)).status).toBe(400);
    expect((await hq.http.get(`${api}/online/reports?from=${day}&to=${day}`)).status).toBe(401);
  });
});
