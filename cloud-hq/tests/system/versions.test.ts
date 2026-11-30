import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, startHq, type Hq } from '../helpers';
import { startCtx, type TestCtx } from '../../../branch-server/tests/helpers/app';

// Update safety (docs/07 §5): a real branch server and a real HQ that no longer understand each other. The branch says which version it runs, HQ shows it,
// and when the two cannot work together the branch stops exchanging anything (the shop keeps selling) and carries on by itself the moment one side is upgraded.
let hq: Hq;
let c: TestCtx;
let admin: string;
let cashier: string;
let mode: 'normal' | 'branch-too-old' | 'hq-too-old' = 'normal';
const calls: string[] = [];
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const status = async () => (await c.http.get(`${api}/sync/status`).set(auth(admin))).body;
const until = async (check: () => Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return check();
};
const sell = async () => {
  const res = await c.http.post(`${api}/sales`).set(auth(cashier)).set('Idempotency-Key', crypto.randomUUID()).send(c.newSaleBody());
  expect(res.status).toBe(201);
  return res.body;
};
const hqSales = async () => ((await hq.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))?.n ?? 0) as number;

// What the branch's calls to HQ meet. 'branch-too-old' is HQ refusing this branch (426); 'hq-too-old' is an HQ that answers its ping with a protocol older than the branch's.
const fetchImpl: typeof fetch = async (input, init) => {
  const url = String(input);
  calls.push(url);
  if (mode === 'branch-too-old' && url.includes('/sync/')) {
    return new Response(JSON.stringify({ code: 'BRANCH_TOO_OLD', detail: 'too old' }), {
      status: 426,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const res = await fetch(input, init);
  if (mode === 'hq-too-old' && url.includes('/sync/ping')) {
    const body = (await res.json()) as Record<string, unknown>;
    return new Response(JSON.stringify({ ...body, minBranchProtocol: 2 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return res;
};

beforeAll(async () => {
  hq = await startHq();
  c = await startCtx({ sync: { intervalMs: 60, backoffMs: [60, 200] as [number, number], refusedRetryMs: 150, idleMs: 40, fetchImpl } });
  admin = await c.login('admin');
  cashier = await c.login('cashier');
  await c.openRegister(cashier);
  const enrol = (await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'VER', name: 'Version branch' })).body
    .enrolCode as string;
  expect((await c.http.post(`${api}/sync/connect`).set(auth(admin)).send({ url: hq.url, code: enrol })).status).toBe(200);
  expect(await until(async () => (await status()).state === 'online')).toBe(true);
});
afterAll(async () => {
  await c.close();
  await hq.close();
});

describe('a branch and an HQ on different versions (US-OPS-versions)', () => {
  it('HQ shows which version and protocol the branch runs, with no problem while they match', async () => {
    const find = async () =>
      (
        (await hq.http.get(`${api}/monitoring/branches`).set(adminAuth)).body.branches as {
          code: string;
          version: string | null;
          protocol: number | null;
          problems: string[];
        }[]
      ).find((b) => b.code === 'VER')!;
    expect(await until(async () => (await find()).protocol !== null)).toBe(true);
    const b = await find();
    expect(b.protocol).toBe(1);
    expect(b.version).toMatch(/^[0-9A-Za-z.+-]+$/);
    expect(b.problems.filter((p) => p.startsWith('VERSION'))).toEqual([]);
  });

  for (const which of ['branch-too-old', 'hq-too-old'] as const) {
    it(`${which}: the branch stops exchanging, the shop keeps selling, and everything flows by itself once it is fixed`, async () => {
      expect(await until(async () => (await status()).state === 'online')).toBe(true);
      const before = await hqSales();

      mode = which;
      expect(await until(async () => (await status()).state === 'incompatible')).toBe(true);
      const s = await status();
      expect(s.lastError).toMatch(/Upgrade/);

      // A sale made now is a normal sale at the till...
      const sale = await sell();
      expect(sale.id).toBeGreaterThan(0);
      // ...and nothing goes to HQ while the two cannot understand each other: no batch of records, no pull
      const sentWhileStopped = () =>
        calls.slice(calls.length - 40).filter((u) => /\/sync\/(facts|changes|control)/.test(u) && !u.includes('/ping'));
      calls.length = 0;
      await new Promise((r) => setTimeout(r, 600)); // several rounds
      expect(sentWhileStopped()).toEqual([]);
      expect(await hqSales()).toBe(before);

      // Upgrade (here: the answer is normal again): back online without anybody doing anything, and the sale arrives once
      mode = 'normal';
      expect(await until(async () => (await status()).state === 'online')).toBe(true);
      expect(await until(async () => (await hqSales()) === before + 1)).toBe(true);
    });
  }
});
