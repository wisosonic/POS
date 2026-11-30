import os from 'node:os';
import type { RunConfig, LoadPreview } from '../config';
import type { Check } from './checks';
import type { SyncSample, SystemSample } from './sampler';
import { drift, summarizeWatch, type WatchSample, type WatchSummary } from './watch';
import { HQ, OPS, type Op, type OpSummary, type Recorder } from './stats';

// The report of one run (docs/20 §3): what was asked, what was delivered, how each branch and each kind of request did, how far behind HQ the branches got, and
// whether the money still adds up. A verdict says it in one word.

export type RunStatus = 'queued' | 'running' | 'finished' | 'stopped' | 'failed';
export type Verdict = 'pass' | 'degraded' | 'fail';
export type Phase = { name: string; detail?: string; startedAt: number; endedAt?: number };

export type BranchReport = {
  index: number;
  code: string;
  kind: 'sale' | 'stock';
  tills: number;
  sales: OpSummary;
  salesPerSecond: number;
  /** The most records waiting to go to HQ at any moment, and the most of HQ's changes not yet applied. */
  maxOutbox: number;
  maxHqPending: number;
  ops: Partial<Record<Op, OpSummary>>;
};

export type Report = {
  id: string;
  name: string;
  status: RunStatus;
  verdict: Verdict | null;
  verdictReasons: string[];
  /** Why a run could not start or went wrong. */
  error?: string;
  /** The end of the log of the program that broke, when one did. */
  errorLog?: string;
  config: RunConfig;
  startedAt: number;
  finishedAt: number;
  phases: Phase[];
  load: { target: LoadPreview; trafficSeconds: number; expectedSales: number };
  totals: { sales: OpSummary; salesPerSecond: number; requests: number; failedRequests: number };
  byBranch: BranchReport[];
  byOp: Partial<Record<Op, OpSummary>>;
  errors: { key: string; count: number; example: string }[];
  /** After the traffic stopped: did every branch finish sending to HQ, and how long did it take. */
  catchUp: { caughtUp: boolean; seconds: number; limitSeconds: number };
  checks: Check[];
  machine: {
    cpu: string;
    cores: number;
    memoryGB: number;
    os: string;
    node: string;
    cpuPeakPercent: number;
    cpuAveragePercent: number;
    freeMemoryMinGB: number;
  };
  /** A long run's watch (docs/20 §10): the memory and database size of every program over time, and what drifted. Absent in a report from before the watch existed. */
  watch?: WatchSummary | null;
  /** The p95 of the sales in the first stretch of the traffic against the last one (a tenth of the run each, at least a minute). */
  drift?: { firstP95: number; lastP95: number; windowSeconds: number } | null;
};

export type Series = {
  /** How many seconds each row of `sales` covers (a longer run uses wider windows, so a chart has a few hundred points at most). */
  bucketSeconds: number;
  /** Sales finished in each window, per branch (HQ is 0): divide `ok` by `bucketSeconds` for the rate the chain delivered. */
  sales: { t: number; byBranch: Record<number, { ok: number; failed: number; p95: number }> }[];
  system: SystemSample[];
  sync: SyncSample[];
  /** The memory and database size of every program, every half minute. */
  watch?: WatchSample[];
};

export function machineInfo() {
  return {
    cpu: os.cpus()[0]?.model.trim() ?? 'unknown',
    cores: os.cpus().length,
    memoryGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    os: `${os.type()} ${os.release()}`,
    node: process.version,
  };
}

export type ReportInput = {
  id: string;
  name: string;
  status: RunStatus;
  error?: string;
  errorLog?: string;
  config: RunConfig;
  target: LoadPreview;
  startedAt: number;
  finishedAt: number;
  phases: Phase[];
  rec: Recorder;
  branches: { index: number; code: string; kind: 'sale' | 'stock'; tills: number }[];
  trafficSeconds: number;
  catchUp: Report['catchUp'];
  checks: Check[];
  system: SystemSample[];
  sync: SyncSample[];
  watch?: WatchSample[];
};

export function buildReport(i: ReportInput): { report: Report; series: Series } {
  const { rec } = i;
  const sale = i.branches.filter((b) => b.kind === 'sale');
  const tills = sale.reduce((n, b) => n + b.tills, 0);
  const perSecond = (i.config.traffic.salesPerMinutePerTill * tills) / 60;
  const ramp = Math.min(i.config.traffic.rampUpSeconds, i.trafficSeconds);
  const expectedSales = Math.max(0, Math.round(perSecond * (i.trafficSeconds - ramp / 2)));

  const byOp: Report['byOp'] = {};
  for (const op of OPS) {
    const s = rec.summarize({ op });
    if (s.count > 0) byOp[op] = s;
  }
  const byBranch: BranchReport[] = i.branches.map((b) => {
    const ops: BranchReport['ops'] = {};
    for (const op of OPS) {
      const s = rec.summarize({ op, branch: b.index });
      if (s.count > 0) ops[op] = s;
    }
    const mine = i.sync.map((s) => s.branches[b.index]).filter((x): x is NonNullable<typeof x> => !!x);
    const sales = rec.summarize({ op: 'sale', branch: b.index });
    return {
      index: b.index,
      code: b.code,
      kind: b.kind,
      tills: b.tills,
      sales,
      salesPerSecond: i.trafficSeconds > 0 ? Number((sales.ok / i.trafficSeconds).toFixed(2)) : 0,
      maxOutbox: Math.max(0, ...mine.map((x) => x.outbox ?? 0)),
      maxHqPending: Math.max(0, ...mine.map((x) => x.hqPending ?? 0)),
      ops,
    };
  });

  const sales = rec.summarize({ op: 'sale' });
  const all = rec.summarize();
  const cpu = i.system.map((s) => s.cpuPercent);
  const mem = i.system.map((s) => s.freeMemoryGB);
  const report: Report = {
    id: i.id,
    name: i.name,
    status: i.status,
    verdict: null,
    verdictReasons: [],
    error: i.error,
    errorLog: i.errorLog,
    config: i.config,
    startedAt: i.startedAt,
    finishedAt: i.finishedAt,
    phases: i.phases,
    load: { target: i.target, trafficSeconds: i.trafficSeconds, expectedSales },
    totals: {
      sales,
      salesPerSecond: i.trafficSeconds > 0 ? Number((sales.ok / i.trafficSeconds).toFixed(2)) : 0,
      requests: all.count,
      failedRequests: all.failed,
    },
    byBranch,
    byOp,
    errors: rec.errors().slice(0, 12),
    catchUp: i.catchUp,
    checks: i.checks,
    machine: {
      ...machineInfo(),
      cpuPeakPercent: Math.max(0, ...cpu),
      cpuAveragePercent: cpu.length ? Number((cpu.reduce((n, v) => n + v, 0) / cpu.length).toFixed(1)) : 0,
      freeMemoryMinGB: mem.length ? Number(Math.min(...mem).toFixed(1)) : 0,
    },
  };
  report.watch = i.watch && i.watch.length > 0 ? summarizeWatch(i.watch, i.trafficSeconds, i.config.traffic.rampUpSeconds) : null;
  const windowSeconds = Math.max(60, Math.round(i.trafficSeconds * 0.1));
  const firstFrom = i.config.traffic.rampUpSeconds + 30;
  const first = rec.window('sale', firstFrom, firstFrom + windowSeconds);
  const last = rec.window('sale', Math.max(firstFrom + windowSeconds, i.trafficSeconds - windowSeconds), i.trafficSeconds + 5);
  report.drift = first.count > 0 && last.count > 0 ? { firstP95: first.p95, lastP95: last.p95, windowSeconds } : null;
  const driftReason = report.drift
    ? drift({ count: first.count, p95: first.p95 }, { count: last.count, p95: last.p95 }, i.trafficSeconds)
    : null;
  const verdict = judge(report);
  if (driftReason && verdict.verdict === 'pass') {
    verdict.verdict = 'degraded';
    verdict.reasons.push(driftReason);
  } else if (driftReason && verdict.verdict) verdict.reasons.push(driftReason);
  report.verdict = verdict.verdict;
  report.verdictReasons = verdict.reasons;

  const ids = [HQ, ...i.branches.map((b) => b.index)];
  const bucketSeconds = Math.max(2, Math.ceil(i.trafficSeconds / 240));
  const series: Series = {
    bucketSeconds,
    sales: rec.series('sale', ids, Math.ceil(i.trafficSeconds), bucketSeconds),
    system: i.system,
    sync: i.sync,
    watch: i.watch ?? [],
  };
  return { report, series };
}

/** The verdict (docs/20 §3). A run that never reached its traffic has none. */
export function judge(r: Report): { verdict: Verdict | null; reasons: string[] } {
  if (r.status === 'failed' || r.totals.requests === 0)
    return { verdict: null, reasons: r.status === 'failed' ? [r.error ?? 'the run failed'] : ['no traffic was sent'] };
  const failedChecks = r.checks.filter((c) => !c.ok);
  if (failedChecks.length > 0) return { verdict: 'fail', reasons: failedChecks.map((c) => `${c.scope}: ${c.name} (${c.detail})`) };
  const reasons: string[] = [];
  const failedShare = r.totals.requests > 0 ? r.totals.failedRequests / r.totals.requests : 0;
  if (failedShare >= 0.005)
    reasons.push(`${(failedShare * 100).toFixed(1)}% of requests failed (${r.totals.failedRequests} of ${r.totals.requests})`);
  if (r.load.expectedSales > 0 && r.totals.sales.ok < r.load.expectedSales * 0.85)
    reasons.push(
      `only ${r.totals.sales.ok} sales were made of the ${r.load.expectedSales} asked for (${Math.round((r.totals.sales.ok / r.load.expectedSales) * 100)}%)`,
    );
  if (!r.catchUp.caughtUp) reasons.push(`the branches had not finished sending to HQ after ${r.catchUp.limitSeconds} s`);
  if (r.totals.sales.p95 > 1000) reasons.push(`a sale took ${r.totals.sales.p95} ms at the 95th percentile (more than a second)`);
  if (r.byOp.backup && r.byOp.backup.failed > 0)
    reasons.push(`${r.byOp.backup.failed} of ${r.byOp.backup.count} backups taken during the traffic failed`);
  for (const f of r.watch?.findings ?? []) reasons.push(f);
  return { verdict: reasons.length > 0 ? 'degraded' : 'pass', reasons };
}
