import { randomUUID } from 'node:crypto';
import type { RunConfig } from '../config';
import type { BranchHandle, Chain, Till } from './chain';
import { call, pick } from './http';
import type { Rng } from './rng';
import { HQ, type Recorder } from './stats';
import { makeSale, ProductPicker } from './workload';

// The traffic of a run (docs/20 §1): every till is a loop that sells now and then (the waits between sales are random, so the chain sees bursts and quiet moments, as
// a shop does), a manager at each sale branch opens the dashboard and the big reports, and HQ staff read the chain's reports. Each request is measured.
// Stopping is cooperative: every wait ends the moment the signal fires, and a request already sent is allowed to finish.

const ALL_TIME = '2000-01-01T00:00:00.000Z';

/** Wait, but not past the signal. */
async function nap(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

type Owing = { customerId: number; restLbp: number };

export function runTraffic(chain: Chain, cfg: RunConfig, rec: Recorder, base: Rng, signal: AbortSignal): Promise<void> {
  const t = cfg.traffic;
  const picker = new ProductPicker(chain.products);
  const sale = chain.branches.filter((b) => b.kind === 'sale');
  const totalTills = sale.reduce((n, b) => n + b.tills.length, 0);
  const loops: Promise<void>[] = [];

  const timed = async (
    op: Parameters<Recorder['record']>[0],
    branch: number,
    doCall: () => ReturnType<typeof call>,
    okStatus: number[],
  ) => {
    const r = await doCall();
    rec.record(op, branch, r.startedAt, r.ms, r.status, okStatus.includes(r.status), r.text);
    return r;
  };

  async function tillLoop(b: BranchHandle, till: Till, order: number, owing: Owing[]) {
    const r = base.fork(`till-${b.index}-${till.n}`);
    // The tills join over the ramp-up, spread out, so the chain is not hit by all of them in the same moment.
    await nap(totalTills > 1 ? (order / totalTills) * t.rampUpSeconds * 1000 + r.next() * 500 : 0, signal);
    const perSecond = t.salesPerMinutePerTill / 60;
    while (!signal.aborted) {
      await nap(r.exp(perSecond) * 1000, signal);
      if (signal.aborted) break;
      const made = makeSale(r, picker, b.pricing, t.mix, b.credit, b.regular);
      const token = await till.cashier.token();
      const reply = await timed(
        'sale',
        b.index,
        () =>
          call(b.url, 'POST', '/api/v1/sales', {
            token,
            terminal: till.terminal,
            body: made.body,
            headers: { 'Idempotency-Key': made.key },
          }),
        [201],
      );
      if (reply.status !== 201) continue;
      if (made.kind === 'credit' && made.body.customerId) {
        const rest = pick<number>(reply.json, 'restLbp') ?? 0;
        if (rest >= 2000) owing.push({ customerId: made.body.customerId, restLbp: rest });
      }
      // A manager takes a cash sale's first line back now and then.
      if (made.plain && b.manager && r.next() * 100 < t.returnsPercent) {
        const item = pick<{ id: number; qty: string; lineTotalLbp: number }[]>(reply.json, 'items')?.[0];
        if (item && item.lineTotalLbp >= 1000) {
          const manager = await b.manager.token();
          await timed(
            'return',
            b.index,
            () =>
              call(b.url, 'POST', '/api/v1/returns', {
                token: manager,
                terminal: till.terminal,
                body: {
                  saleId: pick<number>(reply.json, 'id'),
                  items: [{ saleItemId: item.id, qty: item.qty }],
                  reason: 'Stress lab return',
                  refund: { method: 'cash', currency: 'LBP', amount: item.lineTotalLbp },
                },
                headers: { 'Idempotency-Key': randomUUID() },
              }),
            [201],
          );
        }
      }
      // A customer who owes comes back to pay part of it (about one sale in forty).
      if (owing.length > 0 && r.next() < 0.025) {
        const one = owing.splice(r.int(0, owing.length - 1), 1)[0]!;
        const amount = Math.floor(one.restLbp / 2 / 1000) * 1000;
        if (amount >= 1000)
          await timed(
            'customerPayment',
            b.index,
            () =>
              call(b.url, 'POST', `/api/v1/customers/${one.customerId}/payments`, {
                token,
                terminal: till.terminal,
                body: { method: 'cash', currency: 'LBP', amount },
                headers: { 'Idempotency-Key': randomUUID() },
              }),
            [200, 201],
          );
      }
    }
  }

  async function everyLoop(seconds: number, offsetSeconds: number, work: () => Promise<void>) {
    if (seconds <= 0) return;
    await nap(offsetSeconds * 1000, signal);
    while (!signal.aborted) {
      await work();
      await nap(seconds * 1000, signal);
    }
  }

  let order = 0;
  for (const b of sale) {
    const owing: Owing[] = [];
    for (const till of b.tills) loops.push(tillLoop(b, till, order++, owing));
    if (b.manager) {
      const manager = b.manager;
      const r = base.fork(`manager-${b.index}`);
      loops.push(
        everyLoop(t.managerDashboardEverySeconds, r.next() * t.managerDashboardEverySeconds, async () => {
          const token = await manager.token();
          await timed('dashboard', b.index, () => call(b.url, 'GET', '/api/v1/reports/dashboard', { token }), [200]);
        }),
      );
      let flip = 0;
      loops.push(
        everyLoop(t.managerReportEverySeconds, 5 + r.next() * t.managerReportEverySeconds, async () => {
          const token = await manager.token();
          const to = encodeURIComponent(new Date().toISOString());
          const path =
            flip++ % 2 === 0
              ? `/api/v1/reports/sales?groupBy=day&from=${ALL_TIME}&to=${to}`
              : `/api/v1/reports/products?sort=revenue&limit=50&from=${ALL_TIME}&to=${to}`;
          await timed('branchReport', b.index, () => call(b.url, 'GET', path, { token, timeoutMs: 120_000 }), [200]);
        }),
      );
    }
  }
  if (t.hqReadEverySeconds > 0) {
    loops.push(
      everyLoop(t.hqReadEverySeconds, 3, async () => {
        const token = await chain.hq.staff.token();
        const from = encodeURIComponent(new Date(Date.now() - 7 * 86_400_000).toISOString());
        for (const path of [
          '/api/v1/reports/overview',
          `/api/v1/reports/sales?groupBy=branch&from=${from}`,
          '/api/v1/monitoring/branches',
          '/api/v1/monitoring/activity',
        ])
          await timed('hqRead', HQ, () => call(chain.hq.url, 'GET', path, { token, timeoutMs: 60_000 }), [200]);
      }),
    );
  }
  if (t.backupEverySeconds > 0) {
    // A backup while the tills sell: HQ and every branch at the same moment, which is the worst case (a real shop takes its backup at night). A backup is checked in a
    // worker thread (docs/09 §7), and what it costs the sales shows in the sales' own figures.
    loops.push(
      everyLoop(t.backupEverySeconds, t.backupEverySeconds / 2, async () => {
        const jobs = [
          timed(
            'backup',
            HQ,
            async () => call(chain.hq.url, 'POST', '/api/v1/backups', { token: await chain.hq.staff.token(), timeoutMs: 300_000 }),
            [201],
          ),
          ...chain.branches.map((b) =>
            timed(
              'backup',
              b.index,
              async () => call(b.url, 'POST', '/api/v1/backups', { token: await b.admin.token(), timeoutMs: 300_000 }),
              [201],
            ),
          ),
        ];
        await Promise.all(jobs);
      }),
    );
  }
  return Promise.all(loops).then(() => undefined);
}
