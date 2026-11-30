import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { previewLoad, type RunConfig } from '../config';
import { Aborted, buildChain, pool, type Chain, type Ctx } from './chain';
import { checkBranchDatabase, checkHqAgainst, checkHqBoard, checkHqMonitoring, type Check } from './checks';
import { call, pick, sleep } from './http';
import { ProcessManager } from './processes';
import { buildReport, type Phase, type Report, type RunStatus, type Series } from './report';
import { rng } from './rng';
import { CpuMeter, readSync, type SyncSample, type SystemSample } from './sampler';
import { Recorder } from './stats';
import { runTraffic } from './traffic';
import { takeSample, WATCH_EVERY_SECONDS, type WatchSample } from './watch';

// One run from start to report (docs/20 §1). The phases, in order: preparing, starting HQ, starting the branches, connecting, loading the catalog, preparing the tills,
// running (the traffic), draining (waiting for the branches to finish sending to HQ), verifying (the money checks), then the report. A stop during the traffic is not a
// failure: the traffic ends, the chain still drains and is still checked, so a stopped run has a real report. A stop before the traffic ends the run at once.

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

export type RunOptions = {
  id: string;
  /** The folder with `branch-server/` and `cloud-hq/`. */
  repo: string;
  /** This run's folder under data/: the logs and the report go here. */
  runDir: string;
  /** Lists what was started, for a lab that dies (processes.ts `stopLeftovers`). */
  pidFile: string;
};

export type RunHandle = {
  done: Promise<{ report: Report; series: Series }>;
  live: () => Live;
  /** Ends the traffic; the chain still drains and is checked, so a stopped run has a real report. */
  stop: () => void;
  /** Ends everything now (the lab itself is closing): no draining, no checks. */
  kill: () => void;
};

export function startRun(cfg: RunConfig, opts: RunOptions): RunHandle {
  const startedAt = Date.now();
  const phases: Phase[] = [];
  const rec = new Recorder();
  const stopController = new AbortController();
  const system: SystemSample[] = [];
  const sync: SyncSample[] = [];
  const watch: WatchSample[] = [];
  let status: RunStatus = 'running';
  let trafficStarted = false;
  let hard = false;
  let trafficBeganAt = 0;
  let chain: Chain | null = null;

  const logsDir = join(opts.runDir, 'logs');
  mkdirSync(logsDir, { recursive: true });
  const log = (m: string) => appendFileSync(join(opts.runDir, 'run.log'), `${new Date().toISOString()}  ${m}\n`);
  const phase = (name: string, detail?: string) => {
    const now = Date.now();
    const last = phases[phases.length - 1];
    if (last && !last.endedAt && last.name === name) {
      // The same step going on with a new detail (closing the registers, then the checks): one step, not two.
      last.detail = detail;
      log(`phase: ${name}${detail ? ` (${detail})` : ''}`);
      return;
    }
    if (last && !last.endedAt) last.endedAt = now;
    phases.push({ name, detail, startedAt: now });
    log(`phase: ${name}${detail ? ` (${detail})` : ''}`);
  };

  const live = (): Live => {
    const current = phases[phases.length - 1];
    const base = { status, phase: current?.name ?? 'preparing', detail: current?.detail, phases: [...phases], startedAt };
    if (!trafficStarted || !chain) return { ...base, traffic: null };
    const now = Date.now();
    const sampleSync = sync[sync.length - 1];
    const lastSystem = system[system.length - 1];
    const recent = rec.recent('sale', 10_000, now);
    return {
      ...base,
      traffic: {
        startedAt: trafficBeganAt,
        elapsedSeconds: Math.round((now - trafficBeganAt) / 1000),
        targetSeconds: cfg.traffic.durationSeconds,
        sales: (() => {
          const s = rec.summarize({ op: 'sale' });
          return { ok: s.ok, failed: s.failed };
        })(),
        recent: { perSecond: recent.perSecond, p95: recent.p95, failed: recent.failed },
        byBranch: chain.branches
          .filter((b) => b.kind === 'sale')
          .map((b) => {
            const mine = rec.recent('sale', 10_000, now, b.index);
            return {
              index: b.index,
              code: b.code,
              perSecond: mine.perSecond,
              p95: mine.p95,
              failed: mine.failed,
              outbox: sampleSync?.branches[b.index]?.outbox ?? null,
              hqPending: sampleSync?.branches[b.index]?.hqPending ?? null,
            };
          }),
        cpuPercent: lastSystem?.cpuPercent ?? null,
        freeMemoryGB: lastSystem?.freeMemoryGB ?? null,
      },
    };
  };

  const execute = async (): Promise<{ report: Report; series: Series }> => {
    const work = mkdtempSync(join(os.tmpdir(), 'pos-stress-'));
    const pm = new ProcessManager(logsDir, opts.pidFile);
    const checks: Check[] = [];
    let error: string | undefined;
    let errorLog: string | undefined;
    let catchUp = { caughtUp: true, seconds: 0, limitSeconds: cfg.limits.drainSeconds };
    let trafficSeconds = 0;
    try {
      phase('preparing');
      const ctx: Ctx = {
        repo: opts.repo,
        work,
        pm,
        phase,
        ensure: () => {
          if (stopController.signal.aborted && !trafficStarted) throw new Aborted();
        },
        log,
      };
      chain = await buildChain(cfg, ctx);
      const built = chain;

      // ------------------------------------------------------------ the traffic
      phase('running');
      const trafficAbort = new AbortController();
      const onStop = () => trafficAbort.abort();
      stopController.signal.addEventListener('abort', onStop);
      if (stopController.signal.aborted) onStop();
      const timer = setTimeout(() => trafficAbort.abort(), cfg.traffic.durationSeconds * 1000);
      rec.startedAt = Date.now();
      trafficBeganAt = rec.startedAt;
      trafficStarted = true;
      const cpu = new CpuMeter();
      cpu.percent();
      const systemTimer = setInterval(
        () =>
          system.push({
            t: Math.round((Date.now() - trafficBeganAt) / 1000),
            cpuPercent: cpu.percent(),
            freeMemoryGB: Number((os.freemem() / 1024 ** 3).toFixed(2)),
          }),
        1000,
      );
      // The long-run watch (docs/20 §10): memory and database sizes, every half minute, also written to watch.jsonl as they come.
      const dbs: Record<string, string> = { hq: built.hq.dbPath };
      for (const b of built.branches) dbs[b.program] = b.dbPath;
      let watchBusy = false;
      const watchNow = () => {
        if (watchBusy) return;
        watchBusy = true;
        const at = Math.round((Date.now() - trafficBeganAt) / 1000);
        takeSample(at, pm.pids(), dbs)
          .then((sample) => {
            watch.push(sample);
            appendFileSync(join(opts.runDir, 'watch.jsonl'), JSON.stringify(sample) + '\n');
          })
          .catch(() => undefined)
          .finally(() => (watchBusy = false));
      };
      watchNow();
      const watchTimer = setInterval(watchNow, WATCH_EVERY_SECONDS * 1000);
      let syncBusy = false;
      const syncTimer = setInterval(() => {
        if (syncBusy) return;
        syncBusy = true;
        readSync(built, Math.round((Date.now() - trafficBeganAt) / 1000))
          .then((s) => sync.push(s))
          .catch(() => undefined)
          .finally(() => (syncBusy = false));
      }, 5000);
      try {
        await runTraffic(built, cfg, rec, rng(cfg.seed), trafficAbort.signal);
      } finally {
        clearTimeout(timer);
        clearInterval(systemTimer);
        clearInterval(watchTimer);
        clearInterval(syncTimer);
        stopController.signal.removeEventListener('abort', onStop);
      }
      trafficSeconds = Math.max(1, (Date.now() - trafficBeganAt) / 1000);
      log(`traffic ended after ${trafficSeconds.toFixed(0)} s: ${rec.count} requests`);

      // ------------------------------------------------------------ draining: every branch finishes sending to HQ
      const drain = async (limitSeconds: number): Promise<{ caughtUp: boolean; seconds: number }> => {
        const began = Date.now();
        for (;;) {
          const s = await readSync(built, Math.round((Date.now() - trafficBeganAt) / 1000));
          sync.push(s);
          if (Object.values(s.branches).every((b) => b.online && b.outbox === 0))
            return { caughtUp: true, seconds: Math.round((Date.now() - began) / 100) / 10 };
          if (Date.now() - began > limitSeconds * 1000) return { caughtUp: false, seconds: limitSeconds };
          await sleep(2000);
        }
      };
      if (hard) throw new Aborted();
      phase('draining');
      catchUp = { ...(await drain(cfg.limits.drainSeconds)), limitSeconds: cfg.limits.drainSeconds };

      // ------------------------------------------------------------ verifying
      if (hard) throw new Aborted();
      phase('verifying', 'closing the registers');
      for (const b of built.branches.filter((x) => x.kind === 'sale')) checks.push(...(await closeRegisters(b)));
      await drain(30); // the closings travel to HQ too
      phase('verifying', 'the money checks');
      for (const b of built.branches) {
        const mine = rec.summarize({ op: 'sale', branch: b.index });
        checks.push(...checkBranchDatabase(b, mine.ok, mine.failed));
      }
      const hqChecks: Check[][] = [];
      await pool(built.branches, 3, async (b, i) => void (hqChecks[i] = await checkHqAgainst(b)));
      checks.push(...hqChecks.flat(), ...(await checkHqMonitoring(built)), ...(await checkHqBoard(built)));
      status = stopController.signal.aborted ? 'stopped' : 'finished';
    } catch (e) {
      if (e instanceof Aborted) status = 'stopped';
      else {
        status = 'failed';
        error = e instanceof Error ? e.message : String(e);
        errorLog = pm
          .names()
          .map((n) => `--- ${n}\n${pm.tail(n, 8)}`)
          .join('\n');
        log(`failed: ${error}`);
      }
    } finally {
      phase('cleaning up');
      await pm.stopAll();
      if (!cfg.limits.keepData) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      else log(`the databases were kept in ${work}`);
      const last = phases[phases.length - 1];
      if (last && !last.endedAt) last.endedAt = Date.now();
    }
    const finishedAt = Date.now();
    const finalStatus = status;
    // The branches as the report lists them: from the chain when it was built, else from the configuration (a run that failed or was stopped early).
    const branchesOut = cfg.branches.map((b, i) => ({
      index: i + 1,
      code: `B${String(i + 1).padStart(2, '0')}`,
      kind: b.kind,
      tills: b.tills,
    }));
    const out = buildReport({
      id: opts.id,
      name: cfg.name ?? `Run ${opts.id}`,
      status: finalStatus,
      error,
      errorLog,
      config: cfg,
      target: previewLoad(cfg, { cores: os.cpus().length, memoryGB: os.totalmem() / 1024 ** 3 }),
      startedAt,
      finishedAt,
      phases,
      rec,
      branches: branchesOut,
      trafficSeconds,
      catchUp,
      checks,
      system,
      sync,
      watch,
    });
    return out;
  };

  /** Close every register of a branch and compare the figures the server kept all day with the ones it rebuilds from the rows (docs/20 §3). */
  async function closeRegisters(b: Chain['branches'][number]): Promise<Check[]> {
    let drift = 0;
    let failed = 0;
    await pool(b.tills, 8, async (till) => {
      const manager = b.manager ? await b.manager.token() : await b.admin.token();
      const cur = await call(b.url, 'GET', '/api/v1/registers/current', { token: manager, terminal: till.terminal });
      const id = pick<number>(cur.json, 'id');
      const running = pick<{ method: string; currency: string; expected: number }[]>(cur.json, 'balances');
      if (cur.status !== 200 || !id || !running) return void failed++;
      const closed = await call(b.url, 'POST', `/api/v1/registers/${id}/close`, {
        token: manager,
        terminal: till.terminal,
        body: { countedBalances: running.map((x) => ({ method: x.method, currency: x.currency, amount: Math.max(0, x.expected) })) },
      });
      const rebuilt = pick<{ method: string; currency: string; expected: number }[]>(closed.json, 'balances');
      if (closed.status !== 200 || !rebuilt) return void failed++;
      for (const r of rebuilt) {
        const was = running.find((x) => x.method === r.method && x.currency === r.currency);
        if (was && was.expected !== r.expected) drift++;
      }
    });
    return [
      {
        scope: b.code,
        name: 'every register’s running figures equal what is rebuilt from every sale, refund and movement',
        ok: drift === 0 && failed === 0,
        detail: `${b.tills.length} registers closed, ${drift} figures differ${failed ? `, ${failed} could not be closed` : ''}`,
      },
    ];
  }

  const done = execute();
  return {
    done,
    live,
    stop: () => {
      if (!stopController.signal.aborted) {
        log('stop requested');
        stopController.abort();
      }
    },
    kill: () => {
      hard = true;
      log('the lab is closing: everything is stopped now');
      stopController.abort();
    },
  };
}
