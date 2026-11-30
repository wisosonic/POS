// The shapes the lab's API sends (src/config.ts, src/engine/report.ts, src/store.ts, src/engine/run.ts). Written out here because this folder is built on its own.

export type Op = 'sale' | 'return' | 'customerPayment' | 'dashboard' | 'branchReport' | 'hqRead' | 'backup';
export type RunStatus = 'queued' | 'running' | 'finished' | 'stopped' | 'failed';
export type Verdict = 'pass' | 'degraded' | 'fail';

export type Mix = { cashExact: number; cashChange: number; usd: number; walletSplit: number; omt: number; credit: number };
export type Config = {
  name?: string;
  branches: { kind: 'sale' | 'stock'; tills: number }[];
  catalog: { products: number; customers: number };
  traffic: {
    durationSeconds: number;
    rampUpSeconds: number;
    salesPerMinutePerTill: number;
    mix: Mix;
    returnsPercent: number;
    managerDashboardEverySeconds: number;
    managerReportEverySeconds: number;
    hqReadEverySeconds: number;
    backupEverySeconds: number;
  };
  limits: { drainSeconds: number; keepData: boolean };
  seed: number;
};

export type Limits = {
  branches: number;
  tillsPerBranch: number;
  tills: number;
  products: number;
  customers: number;
  durationSeconds: number;
};
export type Load = {
  branches: number;
  saleBranches: number;
  stockBranches: number;
  tills: number;
  servers: number;
  salesPerSecond: number;
  requestsPerSecond: number;
  expectedSales: number;
  warnings: string[];
};
export type Setup = {
  defaults: Config;
  presets: { key: string; config: Config }[];
  limits: Limits;
  machine: { cores: number; memoryGB: number };
  missing: string[];
  activeId: string | null;
};
export type Issue = { path: string; message: string };

export type Latency = { count: number; mean: number; p50: number; p95: number; p99: number; max: number };
export type OpSummary = Latency & { ok: number; failed: number; statuses: Record<string, number> };
export type Check = { scope: string; name: string; ok: boolean; detail: string };
export type Phase = { name: string; detail?: string; startedAt: number; endedAt?: number };

export type BranchReport = {
  index: number;
  code: string;
  kind: 'sale' | 'stock';
  tills: number;
  sales: OpSummary;
  salesPerSecond: number;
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
  error?: string;
  errorLog?: string;
  config: Config;
  startedAt: number;
  finishedAt: number;
  phases: Phase[];
  load: { target: Load; trafficSeconds: number; expectedSales: number };
  totals: { sales: OpSummary; salesPerSecond: number; requests: number; failedRequests: number };
  byBranch: BranchReport[];
  byOp: Partial<Record<Op, OpSummary>>;
  errors: { key: string; count: number; example: string }[];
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
  watch?: WatchSummary | null;
  drift?: { firstP95: number; lastP95: number; windowSeconds: number } | null;
};

export type ProgramTrend = {
  name: string;
  rssBaselineMB: number | null;
  rssEndMB: number | null;
  rssMaxMB: number | null;
  rssGrowthPercent: number | null;
  dbStartMB: number | null;
  dbEndMB: number | null;
  walMaxMB: number | null;
};
export type WatchSummary = {
  everySeconds: number;
  samples: number;
  pauses: { atSeconds: number; seconds: number }[];
  programs: ProgramTrend[];
  findings: string[];
};

export type SystemSample = { t: number; cpuPercent: number; freeMemoryGB: number };
export type SyncSample = { t: number; branches: Record<number, { outbox: number | null; online: boolean; hqPending: number | null }> };
export type Series = {
  bucketSeconds: number;
  sales: { t: number; byBranch: Record<number, { ok: number; failed: number; p95: number }> }[];
  system: SystemSample[];
  sync: SyncSample[];
};

export type RunSummary = {
  id: string;
  name: string;
  status: RunStatus;
  verdict: Verdict | null;
  startedAt: number;
  finishedAt: number | null;
  branches: number;
  saleBranches: number;
  tills: number;
  sales: number;
  salesPerSecond: number;
  salesP95: number;
  failedRequests: number;
};

export type Live = {
  status: RunStatus;
  phase: string;
  detail?: string;
  phases: Phase[];
  startedAt: number;
  traffic: null | {
    startedAt: number;
    elapsedSeconds: number;
    targetSeconds: number;
    sales: { ok: number; failed: number };
    recent: { perSecond: number; p95: number; failed: number };
    byBranch: {
      index: number;
      code: string;
      perSecond: number;
      p95: number;
      failed: number;
      outbox: number | null;
      hqPending: number | null;
    }[];
    cpuPercent: number | null;
    freeMemoryGB: number | null;
  };
};

export type RunDetail = { summary: RunSummary; config: Config | null; live: Live | null; report: Report | null };
