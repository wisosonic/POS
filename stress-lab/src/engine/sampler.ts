import os from 'node:os';
import type { Chain } from './chain';
import { call, pick } from './http';

// How the chain and the PC are doing while the traffic runs, once every few seconds: the CPU and the free memory of the whole PC (the load generator and every server
// share it, so the figures say how much of the result is the PC), and for every branch how many records are still waiting to go to HQ and how many of HQ's changes the
// branch has not applied yet. The sync poll reads each branch's status, which counts a few tables: it is gentle, and is not done every second on purpose.

export type SystemSample = { t: number; cpuPercent: number; freeMemoryGB: number };
export type SyncSample = { t: number; branches: Record<number, { outbox: number | null; online: boolean; hqPending: number | null }> };

export class CpuMeter {
  private last = this.read();
  private read() {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    return { idle, total };
  }
  /** The share of the whole PC's processing used since the last call. */
  percent(): number {
    const now = this.read();
    const idle = now.idle - this.last.idle;
    const total = now.total - this.last.total;
    this.last = now;
    return total <= 0 ? 0 : Math.round((1 - idle / total) * 1000) / 10;
  }
}

export async function readSync(chain: Chain, t: number): Promise<SyncSample> {
  const hq = await call(chain.hq.url, 'GET', '/api/v1/monitoring/branches', { token: await chain.hq.staff.token(), timeoutMs: 15_000 });
  const rows = pick<{ code: string; pendingChanges: number }[]>(hq.json, 'branches') ?? [];
  const out: SyncSample['branches'] = {};
  await Promise.all(
    chain.branches.map(async (b) => {
      const r = await call(b.url, 'GET', '/api/v1/sync/status', { token: await b.admin.token(), timeoutMs: 15_000 });
      out[b.index] = {
        outbox: r.status === 200 ? (pick<number>(r.json, 'progress', 'pending') ?? null) : null,
        online: pick<string>(r.json, 'state') === 'online',
        hqPending: rows.find((x) => x.code === b.code)?.pendingChanges ?? null,
      };
    }),
  );
  return { t, branches: out };
}
