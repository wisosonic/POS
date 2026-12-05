import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { listActivity } from '../../src/modules/terminals/activity';
import { startCtx, type TestCtx } from '../helpers/app';

// Health and activity of the tills (docs/21-till-and-branch-activity.md): who answers, whose register is open, what each till sold today, what needs a look, and one till live.
let c: TestCtx;
let cashier: string;
let manager: string;
let admin: string;
let t1 = ''; // device tokens
let t2 = '';
let id1 = 0;
let id2 = 0;
let id3 = 0; // a till that was never enrolled
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const dev = (t: string) => ({ 'X-Terminal-Token': t });
const get = (path: string, token = manager) => c.http.get(`${api}${path}`).set(auth(token));
const sell = (user: string, device: string, over: Record<string, unknown> = {}) =>
  c.http.post(`${api}/sales`).set(auth(user)).set(dev(device)).set('Idempotency-Key', randomUUID()).send(c.newSaleBody(over));
const open = (user: string, device: string) =>
  c.http
    .post(`${api}/registers/open`)
    .set(auth(user))
    .set(dev(device))
    .send({
      openingBalances: [
        { method: 'cash', currency: 'USD', amount: 0 },
        { method: 'cash', currency: 'LBP', amount: 3_000_000 },
      ],
    });
const enrol = async (id: number) => {
  const code = (await c.http.post(`${api}/terminals/${id}/enrol-code`).set(auth(admin))).body.enrolCode as string;
  return (await c.http.post(`${api}/terminals/enrol`).set(auth(admin)).send({ code })).body.token as string;
};
const activity = async (now?: Date) => listActivity(c.app.database, c.app.tillWatch, now);
const mine = async (id: number, now?: Date) => (await activity(now)).data.find((t) => t.id === id)!;

beforeAll(async () => {
  c = await startCtx();
  cashier = await c.login('cashier');
  manager = await c.login('manager');
  admin = await c.login('admin');
  id1 = 1; // the seeded T1
  t1 = await enrol(id1);
  const second = await c.http.post(`${api}/terminals`).set(auth(admin)).send({ name: 'Till 2' });
  id2 = second.body.terminal.id;
  const third = await c.http.post(`${api}/terminals`).set(auth(admin)).send({ name: 'Till 3' });
  id3 = third.body.terminal.id;
  const code2 = second.body.enrolCode as string;
  t2 = (await c.http.post(`${api}/terminals/enrol`).set(auth(admin)).send({ code: code2 })).body.token as string;
});
afterAll(() => c.close());

describe('US-activity: who may see it', () => {
  it('a manager and an admin see every till and one till live; a cashier and a stranger see nothing', async () => {
    for (const token of [manager, admin]) {
      expect((await get('/terminals/activity', token)).status).toBe(200);
      expect((await get(`/terminals/${id1}/activity`, token)).status).toBe(200);
    }
    expect((await get('/terminals/activity', cashier)).status).toBe(403);
    expect((await get(`/terminals/${id1}/activity`, cashier)).status).toBe(403);
    expect((await c.http.get(`${api}/terminals/activity`)).status).toBe(401);
    expect((await c.http.get(`${api}/terminals/${id1}/activity`)).status).toBe(401);
  });

  it('refuses a till that does not exist and a nonsense limit', async () => {
    expect((await get('/terminals/9999/activity')).status).toBe(404);
    expect((await get(`/terminals/${id1}/activity?limit=0`)).status).toBe(400);
    expect((await get(`/terminals/${id1}/activity?limit=101`)).status).toBe(400);
    expect((await get(`/terminals/${id1}/activity?limit=abc`)).status).toBe(400);
  });
});

describe('US-activity: is a till alive (its heartbeat)', () => {
  it('a till nobody has heard is offline, one never set up says so, and the summary counts them', async () => {
    const r = (await get('/terminals/activity')).body;
    const byId = new Map<number, { state: string }>(r.data.map((t: { id: number; state: string }) => [t.id, t]));
    expect(byId.get(id1)?.state).toBe('offline');
    expect(byId.get(id2)?.state).toBe('offline');
    expect(byId.get(id3)?.state).toBe('notSetUp');
    expect(r.summary).toMatchObject({ tills: 3, online: 0, notSetUp: 1, registersOpen: 0, salesToday: 0 });
    expect(Date.parse(r.generatedAt)).not.toBeNaN();
  });

  it('the heartbeat (GET /ping) makes that till online and nobody else', async () => {
    expect((await c.http.get(`${api}/ping`).set(dev(t1))).status).toBe(200);
    const a = await mine(id1);
    expect(a.state).toBe('online');
    expect(a.lastHeardAt).not.toBeNull();
    expect((await mine(id2)).state).toBe('offline');
    expect((await get('/terminals/activity')).body.summary.online).toBe(1);
  });

  it('any request that carries the till’s token counts too, and a wrong token counts for nothing', async () => {
    expect((await c.http.get(`${api}/terminals/me`).set(auth(cashier)).set(dev(t2))).status).toBe(200);
    expect((await mine(id2)).state).toBe('online');
    expect((await c.http.get(`${api}/ping`).set(dev('not-a-real-token'))).status).toBe(401);
    expect((await mine(id3)).lastHeardAt).toBeNull();
  });

  it('silent for a while: away, then offline (the thresholds are 20 seconds and 5 minutes)', async () => {
    const heard = Date.parse((await mine(id1)).lastHeardAt!);
    expect((await mine(id1, new Date(heard + 10_000))).state).toBe('online');
    expect((await mine(id1, new Date(heard + 60_000))).state).toBe('away');
    expect((await mine(id1, new Date(heard + 4 * 60_000))).state).toBe('away');
    expect((await mine(id1, new Date(heard + 6 * 60_000))).state).toBe('offline');
  });

  it('a till an admin switched off is "off" and left out of the counts', async () => {
    expect((await c.http.patch(`${api}/terminals/${id3}`).set(auth(admin)).send({ active: false })).status).toBe(200);
    const r = (await get('/terminals/activity')).body;
    expect(r.data.find((t: { id: number }) => t.id === id3).state).toBe('off');
    expect(r.summary.tills).toBe(2);
    expect(r.summary.notSetUp).toBe(0);
  });
});

describe('US-activity: what a till did today', () => {
  let firstSale = 0;
  let creditSale = 0;
  let voidedSale = 0;

  beforeAll(async () => {
    expect((await open(cashier, t1)).status).toBe(201);
    expect((await open(manager, t2)).status).toBe(201);
    const first = await sell(cashier, t1);
    expect(first.status).toBe(201);
    firstSale = first.body.id;
    // a sale on account: the registered customer pays 25,000 of 75,000
    const credit = await sell(cashier, t1, {
      customerId: c.seed.customers.registered.id,
      payments: [{ method: 'cash', currency: 'LBP', amount: 25_000 }],
    });
    expect(credit.status).toBe(201);
    creditSale = credit.body.id;
    const doomed = await sell(cashier, t1);
    voidedSale = doomed.body.id;
    expect(
      (
        await c.http
          .post(`${api}/sales/${voidedSale}/void`)
          .set(auth(manager))
          .set(dev(t1))
          .set('Idempotency-Key', randomUUID())
          .send({ reason: 'Rung up twice' })
      ).status,
    ).toBeLessThan(300);
    // a manager takes the first sale's line back, in cash
    const line = first.body.items[0];
    const back = await c.http
      .post(`${api}/returns`)
      .set(auth(manager))
      .set(dev(t1))
      .set('Idempotency-Key', randomUUID())
      .send({
        saleId: firstSale,
        items: [{ saleItemId: line.id, qty: line.qty }],
        reason: 'Changed their mind',
        refund: { method: 'cash', currency: 'LBP', amount: 75_000 },
      });
    expect(back.status).toBe(201);
    // the customer comes back and pays 10,000 of what they owe
    const paid = await c.http
      .post(`${api}/customers/${c.seed.customers.registered.id}/payments`)
      .set(auth(cashier))
      .set(dev(t1))
      .set('Idempotency-Key', randomUUID())
      .send({ method: 'cash', currency: 'LBP', amount: 10_000 });
    expect(paid.status).toBeLessThan(300);
    // Till 2 sold once, as the manager
    expect((await sell(manager, t2)).status).toBe(201);
  });

  it('adds up the day of each till: sales (a voided one is not a sale), returns, voids, customer payments, the last sale and who made it', async () => {
    const a = await mine(id1);
    expect(a.today).toMatchObject({
      sales: 2, // the first sale and the one on account; the voided one is counted apart
      totalLbp: 150_000,
      averageBasketLbp: 75_000,
      voids: 1,
      returns: 1,
      returnedLbp: 75_000,
      customerPayments: 1,
      customerPaymentsLbp: 10_000,
      lastSaleBy: 'Test cashier',
    });
    expect(Date.parse(a.today.lastSaleAt!)).toBeGreaterThan(Date.now() - 60_000);
    const b = await mine(id2);
    expect(b.today).toMatchObject({ sales: 1, totalLbp: 75_000, voids: 0, returns: 0, customerPayments: 0, lastSaleBy: 'Test manager' });
    const s = (await get('/terminals/activity')).body.summary;
    expect(s).toMatchObject({ registersOpen: 2, salesToday: 3, totalTodayLbp: 225_000 });
  });

  it('says whose register is open and since when', async () => {
    const a = await mine(id1);
    expect(a.register).toMatchObject({ openedBy: 'Test cashier' });
    expect(a.register!.openMinutes).toBeLessThan(5);
    expect(a.register!.sessionId).toBeGreaterThan(0);
    expect((await mine(id2)).register?.openedBy).toBe('Test manager');
  });

  it('one till live: the register’s expected balances, the hours of the day, and the events newest first', async () => {
    const r = (await get(`/terminals/${id1}/activity`)).body;
    expect(r.till.id).toBe(id1);
    // the register: 3,000,000 + 75,000 + 25,000 (the two sales) + 75,000 (the voided one went out again) - 75,000 (refund) + 10,000 (payment), in cash LBP
    const lbp = r.balances.find((b: { method: string; currency: string }) => b.method === 'cash' && b.currency === 'LBP');
    expect(lbp).toMatchObject({ opening: 3_000_000, expected: 3_000_000 + 75_000 + 25_000 - 75_000 + 10_000 });
    expect(r.hourly).toHaveLength(24);
    expect(r.hourly.reduce((n: number, h: { sales: number }) => n + h.sales, 0)).toBe(2);
    expect(r.hourly.reduce((n: number, h: { totalLbp: number }) => n + h.totalLbp, 0)).toBe(150_000);

    const kinds = r.events.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['sale', 'return', 'customerPayment', 'registerOpened']));
    const times = r.events.map((e: { at: string }) => e.at);
    expect([...times].sort().reverse()).toEqual(times); // newest first
    const sales = r.events.filter((e: { kind: string }) => e.kind === 'sale');
    expect(sales).toHaveLength(3);
    expect(sales.find((e: { id: number }) => e.id === voidedSale).voided).toBe(true);
    expect(sales.find((e: { id: number }) => e.id === firstSale).voided).toBe(false);
    const onAccount = sales.find((e: { id: number }) => e.id === creditSale);
    expect(onAccount).toMatchObject({
      totalLbp: 75_000,
      restLbp: 40_000, // 50,000 was owed, then the customer's 10,000 payment was applied to this (the oldest open) sale
      customer: 'Test Customer',
      user: 'Test cashier',
      items: 1,
      methods: ['cash'],
    });
    const back = r.events.find((e: { kind: string }) => e.kind === 'return');
    expect(back).toMatchObject({ valueLbp: 75_000, saleRef: expect.any(Number), user: 'Test manager' });
    expect(r.events.find((e: { kind: string }) => e.kind === 'customerPayment')).toMatchObject({
      amount: 10_000,
      customer: 'Test Customer',
    });
  });

  it('the feed is only this till’s: the other till’s sale is not in it, and a limit cuts it', async () => {
    const other = (await get(`/terminals/${id2}/activity`)).body;
    expect(other.events.filter((e: { kind: string }) => e.kind === 'sale')).toHaveLength(1);
    const short = (await get(`/terminals/${id1}/activity?limit=2`)).body;
    expect(short.events).toHaveLength(2);
  });

  it('asking is read-only: nothing is written, however often it is asked', async () => {
    const count = async () =>
      Object.values(
        (await c.app.database.one<Record<string, number>>(
          `SELECT (SELECT COUNT(*) FROM sales) a, (SELECT COUNT(*) FROM audit_log) b, (SELECT COUNT(*) FROM stock_movements) d, (SELECT COUNT(*) FROM register_balances) e`,
        ))!,
      );
    const before = await count();
    for (let i = 0; i < 5; i++) await get(`/terminals/${id1}/activity`);
    await get('/terminals/activity');
    expect(await count()).toEqual(before);
  });
});

describe('US-activity: cash that leaves a register', () => {
  it('an expense paid from the register is one line in the feed (the expense), and a cash-out by hand is still its own line', async () => {
    const session = (await mine(id2)).register!.sessionId;
    const paid = await c.http
      .post(`${api}/expenses`)
      .set(auth(manager))
      .set(dev(t2))
      .send({ title: 'Cleaning supplies', amountMinor: 120_000, currency: 'LBP', payFrom: { method: 'cash' } });
    expect(paid.status).toBe(201);
    const byHand = await c.http
      .post(`${api}/registers/${session}/cash-movements`)
      .set(auth(manager))
      .set(dev(t2))
      .send({ type: 'out', from: { method: 'cash', currency: 'LBP' }, amount: 20_000, reason: 'Taken to the bank' });
    expect(byHand.status).toBeLessThan(300);
    // an expense NOT paid from the register leaves no cash movement and is not hidden either
    const elsewhere = await c.http
      .post(`${api}/expenses`)
      .set(auth(manager))
      .set(dev(t2))
      .send({ title: 'Paid by the owner', amountMinor: 5_000, currency: 'LBP' });
    expect(elsewhere.status).toBe(201);

    const feed = (await get(`/terminals/${id2}/activity`)).body.events as {
      kind: string;
      title?: string;
      reason?: string;
      amount?: number;
    }[];
    const expenses = feed.filter((e) => e.kind === 'expense');
    expect(expenses.map((e) => e.title).sort()).toEqual(['Cleaning supplies']); // the one paid from this register
    expect(expenses[0]!.amount).toBe(120_000);
    const movements = feed.filter((e) => e.kind === 'cashMovement');
    expect(movements.map((e) => e.reason)).toEqual(['Taken to the bank']); // the expense's own cash-out is not repeated
    expect(movements[0]!.amount).toBe(20_000);
  });
});

describe('US-activity: what needs a look', () => {
  it('a register open on a till nobody has heard from for five minutes is flagged, and a till that is heard is not', async () => {
    const heard = Date.parse((await mine(id1)).lastHeardAt!);
    expect((await mine(id1, new Date(heard + 10_000))).alerts).not.toContain('OFFLINE_WITH_MONEY');
    expect((await mine(id1, new Date(heard + 4 * 60_000))).alerts).not.toContain('OFFLINE_WITH_MONEY'); // only away
    expect((await mine(id1, new Date(heard + 10 * 60_000))).alerts).toContain('OFFLINE_WITH_MONEY');
    // no register open, nothing at stake: a quiet till that is offline is not an alert
    expect((await mine(id3, new Date(Date.now() + 3_600_000))).alerts).toEqual([]);
  });

  it('a register left open for more than fourteen hours is flagged', async () => {
    const a = await mine(id1, new Date(Date.now() + 15 * 3_600_000));
    expect(a.alerts).toContain('REGISTER_OPEN_LONG');
    expect((await mine(id1, new Date(Date.now() + 13 * 3_600_000))).alerts).not.toContain('REGISTER_OPEN_LONG');
  });

  it('a receipt that failed to print lately is flagged, with the error, and shows in the feed', async () => {
    await c.app.database.run(
      `INSERT INTO print_jobs (terminal_id, sale_id, kind, bytes, status, error, created_at) VALUES (?, NULL, 'receipt', ?, 'failed', 'The printer is out of paper', ?)`,
      [id2, Buffer.from([0]), new Date().toISOString()],
    );
    const b = await mine(id2);
    expect(b.alerts).toContain('PRINT_FAILING');
    expect(b.printing).toMatchObject({ failedRecently: 1, lastError: 'The printer is out of paper', mode: 'server' });
    const feed = (await get(`/terminals/${id2}/activity`)).body.events;
    expect(feed.find((e: { kind: string }) => e.kind === 'printFailed')).toMatchObject({ error: 'The printer is out of paper' });
    // an old failure is not "lately"
    await c.app.database.run(`UPDATE print_jobs SET created_at = '2020-01-01T00:00:00.000Z' WHERE terminal_id = ?`, [id2]);
    expect((await mine(id2)).alerts).not.toContain('PRINT_FAILING');
  });

  it('a till that prints through an agent that is not answering, with its register open, is flagged', async () => {
    expect((await c.http.patch(`${api}/terminals/${id2}`).set(auth(admin)).send({ printMode: 'agent' })).status).toBe(200);
    const b = await mine(id2);
    expect(b.printing).toMatchObject({ mode: 'agent', agentOnline: false });
    expect(b.alerts).toContain('PRINTER_AGENT_OFFLINE');
    // the same till without a register open is not flagged for it
    expect((await mine(id1)).printing.agentOnline).toBeNull(); // a till that prints on the server has no agent to be offline
  });

  it('the summary counts the tills that need a look', async () => {
    const r = await activity(new Date(Date.now() + 15 * 3_600_000));
    expect(r.summary.withAlerts).toBe(2);
  });
});
