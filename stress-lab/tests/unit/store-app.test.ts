import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig, previewLoad } from '../../src/config';
import { buildReport } from '../../src/engine/report';
import { Recorder } from '../../src/engine/stats';
import type { RunHandle } from '../../src/engine/run';

// The runs store and the API, with a pretend chain (the real one is tested in tests/run): a run that ends only when the test says so.
let dir: string;
let store: typeof import('../../src/store');
let appModule: typeof import('../../src/app');
let runsModule: typeof import('../../src/runs');

const config = parseConfig({ name: 'api test', branches: [{ kind: 'sale', tills: 2 }, { kind: 'stock' }] });
const fake = (cfg: ReturnType<typeof parseConfig>, id: string) => {
  const rec = new Recorder();
  rec.startedAt = Date.now();
  rec.record('sale', 1, Date.now(), 12, 201, true);
  return buildReport({
    id,
    name: cfg.name ?? id,
    status: 'finished',
    config: cfg,
    target: previewLoad(cfg, { cores: 8, memoryGB: 16 }),
    startedAt: Date.now() - 1000,
    finishedAt: Date.now(),
    phases: [],
    rec,
    branches: [{ index: 1, code: 'B01', kind: 'sale', tills: 2 }],
    trafficSeconds: 10,
    catchUp: { caughtUp: true, seconds: 1, limitSeconds: 60 },
    checks: [],
    system: [],
    sync: [],
  });
};

let finish: (() => void) | null = null;
let stopCalls = 0;
let killCalls = 0;
const starter = (cfg: ReturnType<typeof parseConfig>, opts: { id: string }): RunHandle => {
  const result = fake(cfg, opts.id);
  const done = new Promise<typeof result>((resolve) => {
    finish = () => resolve(result);
  });
  return {
    done,
    live: () => ({ status: 'running', phase: 'running', phases: [], startedAt: Date.now(), traffic: null }),
    stop: () => {
      stopCalls++;
      finish?.();
    },
    kill: () => {
      killCalls++;
      finish?.();
    },
  };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'lab-store-'));
  vi.stubEnv('STRESS_DATA', dir);
  vi.stubEnv('STRESS_SKIP_CHECK', '1');
  vi.resetModules();
  store = await import('../../src/store');
  appModule = await import('../../src/app');
  runsModule = await import('../../src/runs');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
beforeEach(() => {
  stopCalls = 0;
  killCalls = 0;
  finish = null;
});

describe('the runs store', () => {
  it('makes sortable ids and refuses anything that is not one (no path can get through an id)', () => {
    const a = store.newRunId(new Date(2026, 10, 30, 14, 5, 9));
    expect(a).toMatch(/^20261130-140509-[0-9a-f]{4}$/);
    expect(store.isRunId(a)).toBe(true);
    for (const bad of [
      '',
      '..',
      '../x',
      '20261130-140509',
      '20261130-140509-ABCD',
      '20261130-140509-abcd/..',
      'a'.repeat(40),
      '20261130-140509-abc\\d',
    ]) {
      expect(store.isRunId(bad), bad).toBe(false);
      expect(() => store.runDir(bad)).toThrow();
    }
  });

  it('keeps a run in plain files, lists them newest first, and deletes only that run’s folder', () => {
    const id1 = store.newRunId(new Date(2026, 0, 1, 10, 0, 0));
    const id2 = store.newRunId(new Date(2026, 0, 2, 10, 0, 0));
    for (const id of [id1, id2]) {
      store.saveStart(id, config);
      expect(store.readSummary(id)?.status).toBe('running');
      const { report, series } = fake(config, id);
      store.saveEnd(id, config, report, series);
    }
    expect(
      store
        .listRuns()
        .map((r) => r.id)
        .slice(0, 2),
    ).toEqual([id2, id1].sort((x, y) => store.readSummary(y)!.startedAt - store.readSummary(x)!.startedAt));
    expect(store.readSummary(id1)).toMatchObject({ status: 'finished', verdict: 'pass', sales: 1, branches: 2, saleBranches: 1, tills: 2 });
    expect(store.readConfig(id1)?.name).toBe('api test');
    expect(store.readReport(id1)?.id).toBe(id1);
    expect(store.readSeries(id1)?.sales).toBeDefined();
    expect(store.deleteRun(id1)).toBe(true);
    expect(store.readReport(id1)).toBeNull();
    expect(store.readReport(id2)?.id).toBe(id2); // the other run is untouched
    expect(store.deleteRun(id1)).toBe(false);
  });

  it('marks a run left "running" by a lab that died as failed, once', () => {
    const id = store.newRunId(new Date(2026, 5, 5, 5, 5, 5));
    store.saveStart(id, config);
    expect(store.markAbandoned()).toBeGreaterThanOrEqual(1);
    expect(store.readSummary(id)?.status).toBe('failed');
    expect(store.markAbandoned()).toBe(0);
  });

  it('a damaged file is a missing report, not a crash', () => {
    const id = store.newRunId(new Date(2026, 6, 6, 6, 6, 6));
    mkdirSync(store.runDir(id), { recursive: true });
    writeFileSync(join(store.runDir(id), 'run.json'), '{ not json');
    expect(store.readSummary(id)).toBeNull();
    expect(store.listRuns().find((r) => r.id === id)).toBeUndefined();
  });
});

describe('the API', () => {
  const build = async () => appModule.buildApp({ runs: new runsModule.RunManager(starter), webDist: join(dir, 'no-screen') });
  const local = { host: '127.0.0.1:4500' };
  const post = (app: Awaited<ReturnType<typeof build>>, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, payload: payload as object, headers: { ...local, ...headers } });
  const get = (app: Awaited<ReturnType<typeof build>>, url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers: { ...local, ...headers } });

  it('tells the screen what it needs before the first run', async () => {
    const app = await build();
    const r = await get(app, '/api/setup');
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.defaults.branches.length).toBeGreaterThan(0);
    expect(body.presets.map((p: { key: string }) => p.key)).toEqual(['tiny', 'small', 'medium', 'large', 'soak']);
    expect(body.limits.branches).toBe(12);
    expect(body.machine.cores).toBeGreaterThan(0);
    expect(body.activeId).toBeNull();
    await app.close();
  });

  it('previews a configuration, and says exactly what is wrong with a bad one', async () => {
    const app = await build();
    const ok = await post(app, '/api/preview', { config: { branches: [{ kind: 'sale', tills: 10 }] } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().load).toMatchObject({ tills: 10, servers: 2 });
    expect(ok.json().config.traffic.durationSeconds).toBe(120); // the defaults filled in
    const bad = await post(app, '/api/preview', { config: { branches: [{ kind: 'stock' }] } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('VALIDATION');
    expect(bad.json().issues[0].message).toMatch(/sale branch/);
    expect((await post(app, '/api/preview', { config: { command: 'rm -rf' } })).statusCode).toBe(400);
    await app.close();
  });

  it('starts a run, refuses a second while one goes, shows it live, stops it, keeps its report, and deletes it only when it is over', async () => {
    const app = await build();
    const started = await post(app, '/api/runs', { config });
    expect(started.statusCode).toBe(201);
    const id = started.json().id as string;
    expect(id).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);

    const again = await post(app, '/api/runs', { config });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'RUN_BUSY', activeId: id });

    const one = (await get(app, `/api/runs/${id}`)).json();
    expect(one.summary.status).toBe('running');
    expect(one.live.phase).toBe('running');
    expect(one.report).toBeNull();
    expect((await get(app, '/api/runs')).json().activeId).toBe(id);

    expect((await app.inject({ method: 'DELETE', url: `/api/runs/${id}`, headers: local })).statusCode).toBe(409); // not while it runs

    expect((await post(app, `/api/runs/${id}/stop`)).statusCode).toBe(202);
    expect(stopCalls).toBe(1);
    await new Promise((r) => setTimeout(r, 50)); // the run ends and is saved
    const after = (await get(app, `/api/runs/${id}`)).json();
    expect(after.summary.status).toBe('finished');
    expect(after.live).toBeNull();
    expect(after.report.verdict).toBe('pass');
    expect((await get(app, `/api/runs/${id}/series`)).statusCode).toBe(200);
    expect((await get(app, '/api/runs')).json().activeId).toBeNull();
    expect((await post(app, `/api/runs/${id}/stop`)).statusCode).toBe(409); // nothing left to stop

    expect((await app.inject({ method: 'DELETE', url: `/api/runs/${id}`, headers: local })).statusCode).toBe(204);
    expect((await get(app, `/api/runs/${id}`)).statusCode).toBe(404);
    await app.close();
  });

  it('a run with a bad configuration never starts, and nothing is left behind', async () => {
    const app = await build();
    const before = readdirSync(join(dir, 'runs')).length;
    const r = await post(app, '/api/runs', { config: { traffic: { durationSeconds: 5 } } });
    expect(r.statusCode).toBe(400);
    expect(readdirSync(join(dir, 'runs')).length).toBe(before);
    await app.close();
  });

  it('closing the lab stops a running chain at once', async () => {
    const manager = new runsModule.RunManager(starter);
    manager.start(config);
    await manager.shutdown();
    expect(killCalls).toBe(1);
    expect(manager.activeId).toBeNull();
  });

  it('answers this PC only: another host name, or a page from another site, is refused', async () => {
    const app = await build();
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: { host: 'evil.example.com' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: { host: '192.168.1.5:4500' } })).statusCode).toBe(403);
    expect((await get(app, '/api/health', { origin: 'https://evil.example.com' })).statusCode).toBe(403);
    expect((await post(app, '/api/runs', { config }, { origin: 'http://evil.example.com' })).statusCode).toBe(403);
    expect((await get(app, '/api/health', { origin: 'http://127.0.0.1:4500' })).statusCode).toBe(200); // the lab's own screen
    expect((await get(app, '/api/health')).statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/health', headers: { host: 'localhost:5175', origin: 'http://localhost:5175' } }))
        .statusCode,
    ).toBe(200); // the dev screen
    await app.close();
  });

  it('a run id or a log name is never a path', async () => {
    const app = await build();
    const id = (await post(app, '/api/runs', { config })).json().id as string;
    for (const bad of ['..', '..%2F..%2Fetc', '20261130-140509-abcd%2F..', 'x']) {
      expect((await get(app, `/api/runs/${bad}`)).statusCode, bad).toBe(404);
      expect((await get(app, `/api/runs/${bad}/log`)).statusCode, bad).toBe(404);
    }
    for (const bad of ['../hq', '..%2Frun', 'a b', 'HQ', 'x'.repeat(30)])
      expect((await get(app, `/api/runs/${id}/log?program=${bad}`)).statusCode, bad).toBe(400);
    expect((await get(app, `/api/runs/${id}/log?program=hq`)).statusCode).toBe(404); // a good name with no such log
    mkdirSync(join(store.runDir(id), 'logs'), { recursive: true });
    writeFileSync(join(store.runDir(id), 'logs', 'hq.log'), 'line one\nline two\n');
    const log = await get(app, `/api/runs/${id}/log?program=hq`);
    expect(log.statusCode).toBe(200);
    expect(log.body).toContain('line two');
    finish?.();
    await new Promise((r) => setTimeout(r, 50));
    await app.close();
  });

  it('answers an unknown error with a plain message, never a stack', async () => {
    const boom = new runsModule.RunManager(() => {
      throw new Error('C:\\secret\\path exploded');
    });
    const app = await appModule.buildApp({ runs: boom, webDist: join(dir, 'no-screen') });
    const r = await post(app, '/api/runs', { config });
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toMatch(/secret|exploded|\\/);
    expect(existsSync(dir)).toBe(true);
    await app.close();
  });
});
