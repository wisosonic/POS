import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunConfig } from './config';
import { stopLeftovers } from './engine/processes';
import type { Report, RunStatus, Series, Verdict } from './engine/report';

// Where the runs are kept (docs/20 §3): one folder per run under data/runs/, plain JSON files, so a report can be read, copied or deleted without the lab:
//   run.json      the summary the list shows (written when the run starts and again when it ends)
//   config.json   the configuration the run was started with
//   report.json   the report;  series.json  the per-second figures;  run.log  what the lab did;  logs/  what each program printed

export const DATA_DIR = resolve(process.env.STRESS_DATA ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data'));
export const RUNS_DIR = join(DATA_DIR, 'runs');
export const PID_FILE = join(DATA_DIR, 'pids.jsonl');

const ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
export const isRunId = (s: string): boolean => ID.test(s);

export function newRunId(now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${stamp}-${randomBytes(2).toString('hex').slice(0, 4)}`;
}

export const runDir = (id: string): string => {
  if (!isRunId(id)) throw new Error('not a run id');
  return join(RUNS_DIR, id);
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

export function summaryOf(id: string, cfg: RunConfig, report?: Report): RunSummary {
  const sale = cfg.branches.filter((b) => b.kind === 'sale');
  return {
    id,
    name: cfg.name ?? `Run ${id}`,
    status: report?.status ?? 'running',
    verdict: report?.verdict ?? null,
    startedAt: report?.startedAt ?? Date.now(),
    finishedAt: report?.finishedAt ?? null,
    branches: cfg.branches.length,
    saleBranches: sale.length,
    tills: sale.reduce((n, b) => n + b.tills, 0),
    sales: report?.totals.sales.ok ?? 0,
    salesPerSecond: report?.totals.salesPerSecond ?? 0,
    salesP95: report?.totals.sales.p95 ?? 0,
    failedRequests: report?.totals.failedRequests ?? 0,
  };
}

const write = (file: string, data: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 1));
};
const read = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

export function saveStart(id: string, cfg: RunConfig): void {
  const dir = runDir(id);
  write(join(dir, 'config.json'), cfg);
  write(join(dir, 'run.json'), summaryOf(id, cfg));
}

export function saveEnd(id: string, cfg: RunConfig, report: Report, series: Series): void {
  const dir = runDir(id);
  write(join(dir, 'report.json'), report);
  write(join(dir, 'series.json'), series);
  write(join(dir, 'run.json'), summaryOf(id, cfg, report));
}

/** The runs, newest first. A run whose lab died before it ended still says "running" in its file: the caller knows which one is really running. */
export function listRuns(): RunSummary[] {
  if (!existsSync(RUNS_DIR)) return [];
  return readdirSync(RUNS_DIR)
    .filter(isRunId)
    .map((id) => read<RunSummary>(join(RUNS_DIR, id, 'run.json')))
    .filter((r): r is RunSummary => r !== null)
    .sort((a, b) => b.startedAt - a.startedAt);
}

export const readReport = (id: string): Report | null => read<Report>(join(runDir(id), 'report.json'));
export const readSeries = (id: string): Series | null => read<Series>(join(runDir(id), 'series.json'));
export const readConfig = (id: string): RunConfig | null => read<RunConfig>(join(runDir(id), 'config.json'));
export const readSummary = (id: string): RunSummary | null => read<RunSummary>(join(runDir(id), 'run.json'));

export function readLog(id: string, lines = 200): string {
  try {
    return readFileSync(join(runDir(id), 'run.log'), 'utf8')
      .split('\n')
      .slice(-lines)
      .join('\n');
  } catch {
    return '';
  }
}

export function deleteRun(id: string): boolean {
  const dir = runDir(id);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return true;
}

/** A run left as "running" by a lab that died: mark it so the list does not lie. Called once at start-up. */
export function markAbandoned(): number {
  let n = 0;
  for (const r of listRuns()) {
    if (r.status !== 'running') continue;
    write(join(runDir(r.id), 'run.json'), { ...r, status: 'failed', finishedAt: Date.now() } satisfies RunSummary);
    n++;
  }
  return n;
}

/** Stop what a lab that died left running (its pid file says what it started). Returns how many were stopped. */
export const stopLeftoversOnce = (): number => stopLeftovers(PID_FILE);
