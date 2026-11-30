// Measuring a run: every request the load generator sends is recorded with its kind, its branch, when it started, how long it took and how it ended.
// From that come the summaries (percentiles per branch and per kind) and the per-second series the report draws.

export type Op = 'sale' | 'return' | 'customerPayment' | 'dashboard' | 'branchReport' | 'hqRead' | 'backup';
export const OPS: readonly Op[] = ['sale', 'return', 'customerPayment', 'dashboard', 'branchReport', 'hqRead', 'backup'];

/** Nearest-rank percentile of an ASCENDING list. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

export type Latency = { count: number; mean: number; p50: number; p95: number; p99: number; max: number };
export function latencyOf(values: readonly number[]): Latency {
  if (values.length === 0) return { count: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((n, v) => n + v, 0);
  return {
    count: sorted.length,
    mean: round(sum / sorted.length),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted[sorted.length - 1]!),
  };
}
const round = (n: number) => Math.round(n * 10) / 10;

export type OpSummary = Latency & { ok: number; failed: number; statuses: Record<string, number> };

/** HQ is "branch 0"; the branches are 1 to N, in the order of the configuration. */
export const HQ = 0;

type Sample = { op: Op; branch: number; t: number; ms: number; status: number; ok: boolean };

export class Recorder {
  private readonly samples: Sample[] = [];
  private readonly examples = new Map<string, { count: number; first: string }>();
  /** When the traffic started (epoch ms): the time axis of every series. */
  startedAt = 0;

  /** `ok` is the caller's idea of success (a 201 for a sale, a 200 for a read); a status of 0 means no answer at all. */
  record(op: Op, branch: number, startedAtMs: number, ms: number, status: number, ok: boolean, detail?: string): void {
    this.samples.push({ op, branch, t: startedAtMs - this.startedAt, ms, status, ok });
    if (!ok) {
      const key = `${op} ${status === 0 ? 'no answer' : status}`;
      const e = this.examples.get(key);
      if (e) e.count++;
      else this.examples.set(key, { count: 1, first: (detail ?? '').slice(0, 240) });
    }
  }

  get count(): number {
    return this.samples.length;
  }

  /** What finished in the last `windowMs` (by the clock of the run): for the live view. Samples arrive in finishing order, so this reads from the end. */
  recent(op: Op, windowMs: number, now: number, branch?: number): { ok: number; failed: number; p95: number; perSecond: number } {
    const since = now - this.startedAt - windowMs;
    const ok: number[] = [];
    let failed = 0;
    for (let i = this.samples.length - 1; i >= 0; i--) {
      const s = this.samples[i]!;
      if (s.t + s.ms < since) break;
      if (s.op !== op || (branch !== undefined && s.branch !== branch)) continue;
      if (s.ok) ok.push(s.ms);
      else failed++;
    }
    ok.sort((a, b) => a - b);
    return { ok: ok.length, failed, p95: round(percentile(ok, 95)), perSecond: Number((ok.length / (windowMs / 1000)).toFixed(2)) };
  }

  summarize(filter: { op?: Op; branch?: number } = {}): OpSummary {
    const picked = this.samples.filter(
      (s) => (filter.op === undefined || s.op === filter.op) && (filter.branch === undefined || s.branch === filter.branch),
    );
    const statuses: Record<string, number> = {};
    for (const s of picked) statuses[String(s.status)] = (statuses[String(s.status)] ?? 0) + 1;
    return {
      ...latencyOf(picked.filter((s) => s.ok).map((s) => s.ms)),
      count: picked.length,
      ok: picked.filter((s) => s.ok).length,
      failed: picked.filter((s) => !s.ok).length,
      statuses,
    };
  }

  /** The p95 of the OK requests of one kind that started between two moments of the run (seconds since the traffic began): a long run compares its first hour with its last. */
  window(op: Op, fromSeconds: number, toSeconds: number): { count: number; p95: number } {
    const list: number[] = [];
    for (const s of this.samples) {
      if (s.op !== op || !s.ok) continue;
      const at = s.t / 1000;
      if (at >= fromSeconds && at < toSeconds) list.push(s.ms);
    }
    list.sort((a, b) => a - b);
    return { count: list.length, p95: round(percentile(list, 95)) };
  }

  /** The failures, grouped by kind and status, with the first answer of each. */
  errors(): { key: string; count: number; example: string }[] {
    return [...this.examples.entries()].map(([key, v]) => ({ key, count: v.count, example: v.first })).sort((a, b) => b.count - a.count);
  }

  /**
   * One row per `bucketSeconds` since the traffic started: for each branch (and HQ) how many requests of the chosen kind finished OK and failed in that
   * window, and the p95 of their latency. `op` is the kind to draw (the sales, normally). `t` is the start of the window, in seconds.
   */
  series(
    op: Op,
    branches: readonly number[],
    seconds: number,
    bucketSeconds = 1,
  ): { t: number; byBranch: Record<number, { ok: number; failed: number; p95: number }> }[] {
    const count = Math.floor(seconds / bucketSeconds) + 1;
    const buckets: Map<number, number[]>[] = Array.from({ length: count }, () => new Map());
    const failed: Map<number, number>[] = Array.from({ length: count }, () => new Map());
    for (const s of this.samples) {
      if (s.op !== op) continue;
      // Counted in the second it FINISHED, which is when a till is free to start another: the rate is what the chain delivered.
      const second = Math.min(count - 1, Math.max(0, Math.floor((s.t + s.ms) / 1000 / bucketSeconds)));
      if (s.ok) {
        const list = buckets[second]!.get(s.branch) ?? [];
        list.push(s.ms);
        buckets[second]!.set(s.branch, list);
      } else failed[second]!.set(s.branch, (failed[second]!.get(s.branch) ?? 0) + 1);
    }
    return buckets.map((byBranch, t) => ({
      t: t * bucketSeconds,
      byBranch: Object.fromEntries(
        branches.map((b) => {
          const list = (byBranch.get(b) ?? []).sort((x, y) => x - y);
          return [b, { ok: list.length, failed: failed[t]!.get(b) ?? 0, p95: round(percentile(list, 95)) }];
        }),
      ),
    }));
  }
}
