import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';

// The long-run watch (docs/20 §10): while the traffic goes on, every half minute, the memory of every program and the size of every database (and its write-ahead file).
// A soak test is not about the speed of one minute, it is about what slowly gets worse: a program that keeps growing, a write-ahead file that is never folded back, the
// first hour against the last. The samples are also written to `watch.jsonl` as they are taken, so a run that is cut short (the PC slept, the lab died) still leaves them.

const run = promisify(execFile);

export const WATCH_EVERY_SECONDS = 30;
/** A run shorter than this only gets the table: too little time for a trend to mean anything. */
export const MIN_SECONDS_FOR_FINDINGS = 1800;

export type ProgramWatch = { rssMB: number | null; dbMB: number | null; walMB: number | null };
export type WatchSample = { t: number; programs: Record<string, ProgramWatch> };

const mb = (bytes: number) => Math.round((bytes / 1024 ** 2) * 10) / 10;

/** Lines of `<pid> <number>` (Windows: bytes from `Get-Process`; Unix: kilobytes from `ps -o pid=,rss=`, so `multiplier` is 1024) as a table of pid to bytes. Anything else is ignored. */
export function parseProcessMemory(out: string, multiplier = 1): Record<number, number> {
  const res: Record<number, number> = {};
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) res[Number(m[1])] = Number(m[2]) * multiplier;
  }
  return res;
}

/** The memory in use by each process, in bytes (null when it cannot be read). Asynchronous: it must not stop the load generator while it asks. */
async function readBytes(pids: number[]): Promise<Record<number, number>> {
  if (pids.length === 0) return {};
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { $_.Id.ToString() + ' ' + $_.WorkingSet64.ToString() }`,
        ],
        { timeout: 15_000, windowsHide: true },
      );
      return parseProcessMemory(stdout);
    }
    const { stdout } = await run('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], { timeout: 10_000 });
    return parseProcessMemory(stdout, 1024);
  } catch {
    return {};
  }
}

const sizeOf = (file: string): number | null => {
  try {
    return mb(statSync(file).size);
  } catch {
    return null;
  }
};

/** One sample: `t` seconds into the traffic; `pids` and `dbs` by program name. */
export async function takeSample(t: number, pids: Record<string, number>, dbs: Record<string, string>): Promise<WatchSample> {
  const bytes = await readBytes(Object.values(pids));
  const programs: WatchSample['programs'] = {};
  for (const name of new Set([...Object.keys(pids), ...Object.keys(dbs)])) {
    const pid = pids[name];
    const b = pid === undefined ? undefined : bytes[pid];
    programs[name] = {
      rssMB: b === undefined ? null : mb(b),
      dbMB: dbs[name] ? sizeOf(dbs[name]!) : null,
      walMB: dbs[name] ? sizeOf(`${dbs[name]}-wal`) : null,
    };
  }
  return { t, programs };
}

export type ProgramTrend = {
  name: string;
  /** The memory once the traffic had settled (a few minutes in), at the end, and the most at any moment. */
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
  /** Gaps in the watch much longer than its interval: the PC was asleep or frozen, and the figures around such a gap say nothing about the software. */
  pauses: { atSeconds: number; seconds: number }[];
  programs: ProgramTrend[];
  /** What a long run found, in words. Empty for a run shorter than half an hour, and for a run that kept steady. */
  findings: string[];
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? null : s[Math.floor(s.length / 2)]!;
};

export function summarizeWatch(samples: readonly WatchSample[], trafficSeconds: number, rampSeconds: number): WatchSummary {
  const pauses: WatchSummary['pauses'] = [];
  for (let i = 1; i < samples.length; i++) {
    const gap = samples[i]!.t - samples[i - 1]!.t;
    if (gap > WATCH_EVERY_SECONDS * 3) pauses.push({ atSeconds: samples[i - 1]!.t, seconds: gap });
  }
  const names = [...new Set(samples.flatMap((s) => Object.keys(s.programs)))];
  const settled = Math.max(rampSeconds, Math.min(300, trafficSeconds * 0.1));
  const programs: ProgramTrend[] = names.map((name) => {
    const series = samples.map((s) => ({ t: s.t, p: s.programs[name] })).filter((x): x is { t: number; p: ProgramWatch } => !!x.p);
    const rss = series.filter((x) => x.p.rssMB !== null);
    const baseline = median(
      rss
        .filter((x) => x.t >= settled)
        .slice(0, 5)
        .map((x) => x.p.rssMB!),
    );
    const end = median(rss.slice(-5).map((x) => x.p.rssMB!));
    const dbs = series.map((x) => x.p.dbMB).filter((x): x is number => x !== null);
    const wals = series.map((x) => x.p.walMB).filter((x): x is number => x !== null);
    return {
      name,
      rssBaselineMB: baseline,
      rssEndMB: end,
      rssMaxMB: rss.length ? Math.max(...rss.map((x) => x.p.rssMB!)) : null,
      rssGrowthPercent: baseline && end ? Math.round(((end - baseline) / baseline) * 1000) / 10 : null,
      dbStartMB: dbs[0] ?? null,
      dbEndMB: dbs.length ? dbs[dbs.length - 1]! : null,
      walMaxMB: wals.length ? Math.max(...wals) : null,
    };
  });

  const findings: string[] = [];
  if (trafficSeconds >= MIN_SECONDS_FOR_FINDINGS) {
    for (const p of programs) {
      if (p.rssBaselineMB && p.rssEndMB && p.rssEndMB > p.rssBaselineMB * 1.5 && p.rssEndMB - p.rssBaselineMB > 150)
        findings.push(
          `${p.name}: memory grew from ${p.rssBaselineMB} MB to ${p.rssEndMB} MB (${p.rssGrowthPercent}%) after the traffic had settled: a leak, or a cache that never empties`,
        );
      if (p.walMaxMB !== null && p.walMaxMB > 256)
        findings.push(
          `${p.name}: the write-ahead file reached ${p.walMaxMB} MB: SQLite was not folding it back into the database fast enough`,
        );
    }
    const lost = pauses.reduce((n, x) => n + x.seconds, 0);
    if (pauses.length > 0)
      findings.push(
        `the PC (or the lab) stood still ${pauses.length} time(s), ${Math.round(lost / 60)} minutes in all (sleep?): the figures around ${pauses.length === 1 ? 'it' : 'them'} are not about the software; turn sleep off for a soak test`,
      );
  }
  return { everySeconds: WATCH_EVERY_SECONDS, samples: samples.length, pauses, programs, findings };
}

/** Is the last stretch of sales slower than the first one, by more than noise? Both windows are a tenth of the traffic (at least a minute), after the ramp-up. */
export function drift(first: { count: number; p95: number }, last: { count: number; p95: number }, trafficSeconds: number): string | null {
  if (trafficSeconds < MIN_SECONDS_FOR_FINDINGS || first.count < 200 || last.count < 200) return null;
  if (last.p95 > first.p95 * 2 && last.p95 - first.p95 > 50)
    return `sales got slower during the run: p95 ${first.p95} ms in the first stretch and ${last.p95} ms in the last`;
  return null;
}
