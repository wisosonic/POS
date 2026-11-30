import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config';
import { startRun } from '../../src/engine/run';
import { missingParts, repoRoot } from '../../src/paths';
import { PRESETS } from '../../src/presets';

// A REAL chain, started as programs (docs/20): HQ, a branch server and two tills, in miniature. Slow (about a minute each) and it needs branch-server and cloud-hq installed
// next to this project. What is proven here is what the unit tests cannot: that the phases really run, that a stop at any moment still ends in a report (or a clean
// refusal), and that nothing is left behind (no program running, no temp folder, no secret in a file).
const parts = missingParts();
const run = parts.length === 0 ? describe : describe.skip;

let data: string;
const tmpFolders = () => readdirSync(os.tmpdir()).filter((n) => n.startsWith('pos-stress-'));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const tiny = (over: Record<string, unknown> = {}) => parseConfig({ ...(PRESETS.tiny as object), ...over });
const options = (name: string, repo = repoRoot()) => ({ id: name, repo, runDir: join(data, name), pidFile: join(data, `${name}.pids`) });
const pidsOf = (file: string): number[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => (JSON.parse(l) as { pid: number }).pid)
    : [];
const until = async (what: string, check: () => boolean, ms = 240_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`gave up waiting for ${what}`);
};

beforeAll(() => {
  data = mkdtempSync(join(os.tmpdir(), 'lab-run-test-'));
});
afterAll(() => rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }));

run('a real chain (US-stress)', () => {
  it('a tiny chain goes through every phase, passes every money check, and leaves nothing behind', async () => {
    const before = tmpFolders().length;
    const o = options('pass');
    const handle = startRun(tiny(), o);
    await until('the traffic to start', () => handle.live().traffic !== null);
    const pids = pidsOf(o.pidFile); // HQ and the branch, while they run
    expect(pids.length).toBeGreaterThanOrEqual(2);
    expect(pids.every(alive)).toBe(true);

    const { report, series } = await handle.done;
    expect(report.status).toBe('finished');
    expect(report.verdict).toBe('pass');
    expect(report.verdictReasons).toEqual([]);
    expect(report.totals.sales.ok).toBeGreaterThan(10);
    expect(report.totals.sales.failed).toBe(0);
    expect(report.totals.failedRequests).toBe(0);
    expect(report.catchUp.caughtUp).toBe(true);
    expect(report.checks.length).toBeGreaterThanOrEqual(10);
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.checks.map((c) => c.name).join('|')).toMatch(/HQ holds exactly what this branch holds/);
    expect(report.checks.map((c) => c.name).join('|')).toMatch(/running figures equal what is rebuilt/);
    expect(report.phases.map((p) => p.name)).toEqual([
      'preparing',
      'starting-hq',
      'loading-catalog',
      'starting-branches',
      'connecting',
      'loading-catalog',
      'preparing-tills',
      'running',
      'draining',
      'verifying',
      'cleaning up',
    ]);
    expect(report.byOp.sale?.count).toBe(report.totals.sales.count);
    expect(report.byOp.hqRead?.count).toBeGreaterThan(0);
    expect(report.byOp.dashboard?.count).toBeGreaterThan(0);
    expect(series.sales.length).toBeGreaterThan(3);
    expect(series.system.length).toBeGreaterThan(5);

    // nothing left behind
    expect(pids.some(alive)).toBe(false);
    expect(existsSync(o.pidFile)).toBe(false);
    expect(tmpFolders().length).toBe(before);
    const logs = readdirSync(join(o.runDir, 'logs'));
    expect(logs).toEqual(expect.arrayContaining(['hq.log', 'branch-1.log']));
    // no secret anywhere the lab wrote: not in the logs, not in the report
    const written = [
      ...logs.map((l) => readFileSync(join(o.runDir, 'logs', l), 'utf8')),
      readFileSync(join(o.runDir, 'run.log'), 'utf8'),
      JSON.stringify(report),
    ].join('\n');
    expect(written).not.toMatch(/X-Terminal-Token|"password"|accessToken|Bearer [A-Za-z0-9_-]{20,}/);
  });

  it('a stop in the middle of the traffic ends the traffic at once, and the chain still catches up and is checked: a real report', async () => {
    const o = options('stop');
    const handle = startRun(
      tiny({ traffic: { ...(PRESETS.tiny as { traffic: object }).traffic, durationSeconds: 120, rampUpSeconds: 2 } }),
      o,
    );
    await until('3 seconds of traffic', () => (handle.live().traffic?.elapsedSeconds ?? 0) >= 3);
    handle.stop();
    const { report } = await handle.done;
    expect(report.status).toBe('stopped');
    expect(report.load.trafficSeconds).toBeLessThan(60); // it did not run its 120 s
    expect(report.totals.sales.ok).toBeGreaterThan(0);
    expect(report.checks.length).toBeGreaterThanOrEqual(10); // still checked
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.verdict).toBe('pass'); // a stop is not a failure
    expect(report.catchUp.caughtUp).toBe(true);
    expect(pidsOf(o.pidFile)).toEqual([]);
  });

  it('a stop while the chain is still being built ends the run at once, without a report of traffic, and leaves nothing behind', async () => {
    const before = tmpFolders().length;
    const o = options('early');
    const handle = startRun(tiny(), o);
    await until('HQ to be started', () => pidsOf(o.pidFile).length >= 1);
    const pids = pidsOf(o.pidFile);
    handle.stop();
    const { report } = await handle.done;
    expect(report.status).toBe('stopped');
    expect(report.verdict).toBeNull();
    expect(report.totals.requests).toBe(0);
    expect(report.checks).toEqual([]);
    expect(pids.some(alive)).toBe(false);
    expect(tmpFolders().length).toBe(before);
  });

  it('a chain that cannot be built says why, keeps the log of what broke, and leaves nothing behind', async () => {
    const before = tmpFolders().length;
    const empty = mkdtempSync(join(os.tmpdir(), 'lab-empty-repo-'));
    try {
      const handle = startRun(tiny(), options('broken', empty));
      const { report } = await handle.done;
      expect(report.status).toBe('failed');
      expect(report.verdict).toBeNull();
      expect(report.error).toMatch(/could not be started|failed/);
      expect(tmpFolders().length).toBe(before);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('a kill (the lab closing) stops every program at once', async () => {
    const o = options('kill');
    const handle = startRun(tiny(), o);
    await until('HQ and the branch', () => pidsOf(o.pidFile).length >= 2);
    const pids = pidsOf(o.pidFile);
    handle.kill();
    await handle.done;
    expect(pids.some(alive)).toBe(false);
  });

  it('backups taken while the tills sell, and the long-run watch, work in a real chain and stay inside the run own folder (docs/20 §10)', async () => {
    const repoBackups = () =>
      ['branch-server', 'cloud-hq'].map((d) => join(repoRoot(), d, 'backups')).map((d) => (existsSync(d) ? readdirSync(d).length : 0));
    const before = repoBackups();
    const o = options('soak');
    const handle = startRun(
      tiny({ traffic: { ...(PRESETS.tiny as { traffic: object }).traffic, durationSeconds: 40, backupEverySeconds: 10 } }),
      o,
    );
    const { report, series } = await handle.done;
    expect(report.status).toBe('finished');
    // HQ and the branch, a few rounds each: all answered 201, none failed
    expect(report.byOp.backup?.count).toBeGreaterThanOrEqual(4);
    expect(report.byOp.backup?.failed).toBe(0);
    expect(report.verdict).toBe('pass');
    // the watch has the memory of every program and the size of every database, and the file the lab keeps as it goes
    expect(report.watch?.samples).toBeGreaterThanOrEqual(1);
    expect(report.watch?.programs.map((x) => x.name).sort()).toEqual(['branch-1', 'hq']);
    for (const prog of report.watch!.programs) {
      expect(prog.rssEndMB).toBeGreaterThan(20);
      expect(prog.dbEndMB).toBeGreaterThan(0);
    }
    expect(series.watch?.length).toBe(report.watch?.samples);
    const lines = readFileSync(join(o.runDir, 'watch.jsonl'), 'utf8').split('\n').filter(Boolean);
    expect(lines.length).toBe(report.watch?.samples);
    // nothing was backed up into the projects' own folders
    expect(repoBackups()).toEqual(before);
  });
});
