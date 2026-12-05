import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { adminAuth, startHq, type Hq } from '../helpers';
import { startCtx, type TestCtx } from '../../../branch-server/tests/helpers/app';

// A REAL branch server and a real HQ (docs/21-till-and-branch-activity.md): the branch tells HQ what its tills are doing, by itself, every few seconds, and the owner's board shows it.
let hq: Hq;
let c: TestCtx;
let admin: string;
let cashier: string;
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const until = async (check: () => Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 60));
  }
  return check();
};
type Till = {
  code: string;
  state: string;
  registerOpen: boolean;
  openedBy: string | null;
  salesToday: number;
  totalTodayLbp: number;
  alerts: string[];
};
type Row = {
  code: string;
  reportState: string;
  reasons: string[];
  status: string;
  report: {
    version: string;
    ageSeconds: number;
    outbox: number;
    backup: Record<string, unknown>;
    today: { sales: number; totalLbp: number; lastSaleAt: string | null; hourlySales: number[] };
    tillsSummary: { registersOpen: number };
    tills: Till[];
  } | null;
};
const mine = async (): Promise<Row> =>
  ((await hq.http.get(`${api}/monitoring/activity`).set(adminAuth)).body.data as Row[]).find((b) => b.code === 'LIVE')!;
const sell = () => c.http.post(`${api}/sales`).set(auth(cashier)).set('Idempotency-Key', randomUUID()).send(c.newSaleBody());

beforeAll(async () => {
  hq = await startHq();
  // the branch's loop is ON and fast, and it reports every 100 ms instead of every 15 s
  c = await startCtx({ sync: { intervalMs: 60, backoffMs: [60, 200] as [number, number], idleMs: 40, statusEveryMs: 100 } });
  admin = await c.login('admin');
  cashier = await c.login('cashier');
  const enrol = (await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'LIVE', name: 'Live branch' })).body.enrolCode as string;
  expect((await c.http.post(`${api}/sync/connect`).set(auth(admin)).send({ url: hq.url, code: enrol })).status).toBe(200);
});
afterAll(async () => {
  await c.close();
  await hq.close();
});

describe('US-activity: the board at HQ follows the branch by itself', () => {
  it('the branch reports with no help: version, a till, nothing sold yet', async () => {
    expect(await until(async () => (await mine()).reportState === 'fresh')).toBe(true);
    const r = (await mine()).report!;
    expect(r.version).toMatch(/^[0-9A-Za-z.+-]+$/);
    expect(r.today).toMatchObject({ sales: 0, totalLbp: 0 });
    expect(r.tills.map((t) => t.code)).toEqual(['T1']);
    expect(r.tillsSummary.registersOpen).toBe(0);
    expect(r.backup).toHaveProperty('configured');
  });

  it('a register opened and sales made at the branch appear on HQ’s board within moments', async () => {
    await c.openRegister(cashier);
    expect((await sell()).status).toBe(201);
    expect((await sell()).status).toBe(201);
    expect(await until(async () => (await mine()).report?.today.sales === 2)).toBe(true);
    const r = (await mine()).report!;
    expect(r.today.totalLbp).toBe(150_000);
    expect(r.today.lastSaleAt).not.toBeNull();
    expect(r.tillsSummary.registersOpen).toBe(1);
    expect(r.tills[0]).toMatchObject({
      code: 'T1',
      state: 'online',
      registerOpen: true,
      openedBy: 'Test cashier',
      salesToday: 2,
      totalTodayLbp: 150_000,
    });
    const hours = r.today.hourlySales;
    expect(hours).toHaveLength(24);
    expect(hours.reduce((n, x) => n + x, 0)).toBe(2);
    const s = (await hq.http.get(`${api}/monitoring/activity`).set(adminAuth)).body.summary;
    expect(s).toMatchObject({ salesToday: 2, totalTodayLbp: 150_000, registersOpen: 1, tillsOnline: 1 });
  });

  it('a till that needs a look at the branch makes the branch need a look at HQ, and clearing it clears it', async () => {
    const till = (await c.app.database.one<{ id: number }>("SELECT id FROM terminals WHERE code = 'T1'"))!.id;
    await c.app.database.run(
      `INSERT INTO print_jobs (terminal_id, kind, bytes, status, error, created_at) VALUES (?, 'receipt', ?, 'failed', 'out of paper', ?)`,
      [till, Buffer.from([0]), new Date().toISOString()],
    );
    expect(await until(async () => (await mine()).reasons.includes('TILL_ALERTS'))).toBe(true);
    expect((await mine()).report!.tills[0]!.alerts).toContain('PRINT_FAILING');
    await c.app.database.run(`UPDATE print_jobs SET created_at = '2020-01-01T00:00:00.000Z' WHERE terminal_id = ?`, [till]);
    expect(await until(async () => !(await mine()).reasons.includes('TILL_ALERTS'))).toBe(true);
  });

  it('a branch that is disconnected stops reporting, and its last report ages (HQ says how old, it does not pass it off as now)', async () => {
    const before = (await mine()).report!.ageSeconds as number;
    expect((await c.http.post(`${api}/sync/disconnect`).set(auth(admin))).status).toBe(200);
    await new Promise((r) => setTimeout(r, 1200));
    const after = (await mine()).report!.ageSeconds as number;
    expect(after).toBeGreaterThan(before);
    expect(after).toBeGreaterThanOrEqual(1);
  });
});
