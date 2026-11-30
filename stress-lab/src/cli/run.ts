// Run one chain from the command line and print its report (the screen does the same through the API):
//
//   npm run run-chain --prefix stress-lab -- [--preset tiny|small|medium|large] [--config file.json] [--duration 60] [--seed 7]
//
// `--config` takes a configuration (see docs/20 §2); a flag after it overrides one value. The run's files go to data/runs/<id>/ like a run started from the screen.
import { readFileSync } from 'node:fs';
import { parseConfig, previewLoad, type RunConfig } from '../config';
import { startRun } from '../engine/run';
import { missingParts, repoRoot } from '../paths';
import { newRunId, PID_FILE, runDir, saveEnd, saveStart, stopLeftoversOnce } from '../store';
import { PRESETS } from '../presets';
import os from 'node:os';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const missing = missingParts();
if (missing.length > 0) {
  console.error(`The stress lab cannot start a chain:\n  ${missing.join('\n  ')}`);
  process.exit(2);
}

let raw: unknown = flag('config') ? JSON.parse(readFileSync(flag('config')!, 'utf8')) : (PRESETS[flag('preset') ?? 'tiny'] ?? PRESETS.tiny);
if (flag('duration') || flag('seed')) {
  const o = raw as { traffic?: Record<string, unknown>; seed?: number };
  raw = {
    ...o,
    traffic: { ...o.traffic, ...(flag('duration') ? { durationSeconds: Number(flag('duration')) } : {}) },
    ...(flag('seed') ? { seed: Number(flag('seed')) } : {}),
  };
}
let cfg: RunConfig;
try {
  cfg = parseConfig(raw);
} catch (e) {
  console.error(`That configuration is not valid:\n${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

const stopped = stopLeftoversOnce();
if (stopped > 0) console.log(`Stopped ${stopped} program(s) left over from an earlier run.`);

const id = newRunId();
const preview = previewLoad(cfg, { cores: os.cpus().length, memoryGB: os.totalmem() / 1024 ** 3 });
console.log(
  `Run ${id}: ${preview.saleBranches} sale + ${preview.stockBranches} stock branches, ${preview.tills} tills, ${cfg.catalog.products} products.`,
);
console.log(
  `Asking for about ${preview.salesPerSecond} sales a second for ${cfg.traffic.durationSeconds} s (about ${preview.expectedSales} sales).`,
);
for (const w of preview.warnings) console.log(`  warning: ${w}`);

saveStart(id, cfg);
const handle = startRun(cfg, { id, repo: repoRoot(), runDir: runDir(id), pidFile: PID_FILE });
process.on('SIGINT', () => {
  console.log('\nStopping (the chain still drains and is checked)...');
  handle.stop();
});
let lastPhase = '';
const ticker = setInterval(() => {
  const l = handle.live();
  if (l.traffic) {
    const t = l.traffic;
    console.log(
      `  running ${String(t.elapsedSeconds).padStart(4)}s  ${t.recent.perSecond.toFixed(1).padStart(6)} sales/s  p95 ${String(t.recent.p95).padStart(6)} ms  ok ${t.sales.ok}  failed ${t.sales.failed}  cpu ${t.cpuPercent ?? '-'}%`,
    );
  } else if (l.phase !== lastPhase) {
    console.log(`  ${l.phase}${l.detail ? ` (${l.detail})` : ''}`);
    lastPhase = l.phase;
  }
}, 2000);

const { report, series } = await handle.done;
clearInterval(ticker);
saveEnd(id, cfg, report, series);

console.log(`\n${report.status.toUpperCase()}${report.verdict ? ` — verdict: ${report.verdict.toUpperCase()}` : ''}`);
if (report.error) console.log(`error: ${report.error}`);
for (const reason of report.verdictReasons) console.log(`  - ${reason}`);
const s = report.totals.sales;
console.log(`sales ${s.ok} ok, ${s.failed} failed; ${report.totals.salesPerSecond}/s; p50 ${s.p50} ms, p95 ${s.p95} ms, p99 ${s.p99} ms`);
for (const b of report.byBranch)
  console.log(`  ${b.code} ${b.kind}: ${b.sales.ok} sales, ${b.salesPerSecond}/s, p95 ${b.sales.p95} ms, backlog max ${b.maxOutbox}`);
console.log(`catch-up: ${report.catchUp.caughtUp ? 'yes' : 'NO'} after ${report.catchUp.seconds} s`);
const failed = report.checks.filter((c) => !c.ok);
console.log(`checks: ${report.checks.length - failed.length} passed, ${failed.length} failed`);
for (const c of failed) console.log(`  FAIL ${c.scope}: ${c.name} — ${c.detail}`);
console.log(`report: ${runDir(id)}`);
process.exit(report.status === 'failed' || report.verdict === 'fail' ? 1 : 0);
