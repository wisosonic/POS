import { describe, expect, it } from 'vitest';
import { parseConfig, previewLoad } from '../../src/config';
import { buildReport, judge, type Report, type ReportInput } from '../../src/engine/report';
import { Recorder } from '../../src/engine/stats';

const config = parseConfig({
  branches: [{ kind: 'sale', tills: 2 }, { kind: 'sale', tills: 3 }, { kind: 'stock' }],
  traffic: { durationSeconds: 60, rampUpSeconds: 10, salesPerMinutePerTill: 60 },
});
const branches = [
  { index: 1, code: 'B01', kind: 'sale' as const, tills: 2 },
  { index: 2, code: 'B02', kind: 'sale' as const, tills: 3 },
  { index: 3, code: 'B03', kind: 'stock' as const, tills: 0 },
];

function input(over: Partial<ReportInput> = {}): ReportInput {
  const rec = new Recorder();
  rec.startedAt = 1_000_000;
  // 5 tills x 1 a second x (60 - 5) s = 275 sales expected; make 280, in two branches, fast
  for (let i = 0; i < 280; i++) rec.record('sale', i % 5 < 2 ? 1 : 2, 1_000_000 + i * 200, 10 + (i % 7), 201, true);
  rec.record('dashboard', 1, 1_000_500, 40, 200, true);
  rec.record('hqRead', 0, 1_000_600, 90, 200, true);
  return {
    id: '20261201-120000-abcd',
    name: 'test',
    status: 'finished',
    config,
    target: previewLoad(config, { cores: 12, memoryGB: 16 }),
    startedAt: 1_000_000,
    finishedAt: 1_100_000,
    phases: [],
    rec,
    branches,
    trafficSeconds: 60,
    catchUp: { caughtUp: true, seconds: 2, limitSeconds: 60 },
    checks: [{ scope: 'B01', name: 'database integrity', ok: true, detail: 'ok' }],
    system: [
      { t: 1, cpuPercent: 20, freeMemoryGB: 9 },
      { t: 2, cpuPercent: 60, freeMemoryGB: 8 },
    ],
    sync: [
      {
        t: 5,
        branches: {
          1: { outbox: 12, online: true, hqPending: 3 },
          2: { outbox: 4, online: true, hqPending: 9 },
          3: { outbox: 0, online: true, hqPending: null },
        },
      },
    ],
    ...over,
  };
}

describe('the report', () => {
  it('adds up what was sent: totals, each branch, each kind of request, the machine', () => {
    const { report, series } = buildReport(input());
    expect(report.totals.sales).toMatchObject({ count: 280, ok: 280, failed: 0 });
    expect(report.totals.requests).toBe(282);
    expect(report.totals.salesPerSecond).toBeCloseTo(4.67, 1);
    expect(report.load.expectedSales).toBe(275);
    expect(report.byBranch.map((b) => [b.code, b.kind, b.tills])).toEqual([
      ['B01', 'sale', 2],
      ['B02', 'sale', 3],
      ['B03', 'stock', 0],
    ]);
    expect(report.byBranch[0]!.sales.ok + report.byBranch[1]!.sales.ok).toBe(280);
    expect(report.byBranch[2]!.sales.count).toBe(0); // a warehouse sells nothing
    expect(report.byBranch[0]).toMatchObject({ maxOutbox: 12, maxHqPending: 3 });
    expect(report.byBranch[0]!.ops.dashboard?.count).toBe(1);
    expect(report.byOp.hqRead?.count).toBe(1);
    expect(report.byOp.return).toBeUndefined();
    expect(report.machine).toMatchObject({ cpuPeakPercent: 60, cpuAveragePercent: 40, freeMemoryMinGB: 8 });
    expect(series.bucketSeconds).toBe(2);
    expect(series.sales).toHaveLength(31); // 60 s in windows of 2 s, and the one it ends in
    expect(series.sales[1]!.t).toBe(2);
    expect(Object.keys(series.sales[0]!.byBranch)).toEqual(['0', '1', '2', '3']); // HQ is 0
  });

  it('never carries a secret: the report is the configuration, figures and words, nothing else', () => {
    const text = JSON.stringify(buildReport(input()));
    expect(text).not.toMatch(/password|token|secret|Bearer/i);
  });
});

describe('the verdict (docs/20 §3)', () => {
  const verdictOf = (over: Partial<ReportInput>) => {
    const { report } = buildReport(input(over));
    return { verdict: report.verdict, reasons: report.verdictReasons };
  };

  it('pass: all sales made, nothing failed, caught up, every check passed', () => {
    expect(verdictOf({})).toEqual({ verdict: 'pass', reasons: [] });
  });

  it('fail: any check that did not pass, and it says which', () => {
    const v = verdictOf({
      checks: [{ scope: 'B02', name: 'every product’s stock equals the sum of its movements', ok: false, detail: '3 products differ' }],
    });
    expect(v.verdict).toBe('fail');
    expect(v.reasons[0]).toMatch(/B02: every product’s stock/);
    expect(v.reasons[0]).toMatch(/3 products differ/);
  });

  it('degraded: nothing lost but too slow, too many failures, too few sales, or not caught up', () => {
    const slow = new Recorder();
    slow.startedAt = 1_000_000;
    for (let i = 0; i < 280; i++) slow.record('sale', 1, 1_000_000 + i * 200, 1500, 201, true);
    expect(verdictOf({ rec: slow }).reasons.join(' ')).toMatch(/more than a second/);

    const flaky = new Recorder();
    flaky.startedAt = 1_000_000;
    for (let i = 0; i < 280; i++) flaky.record('sale', 1, 1_000_000 + i * 200, 10, i % 50 === 0 ? 0 : 201, i % 50 !== 0);
    expect(verdictOf({ rec: flaky })).toMatchObject({ verdict: 'degraded' });
    expect(verdictOf({ rec: flaky }).reasons.join(' ')).toMatch(/of requests failed/);

    const few = new Recorder();
    few.startedAt = 1_000_000;
    for (let i = 0; i < 100; i++) few.record('sale', 1, 1_000_000 + i * 200, 10, 201, true);
    expect(verdictOf({ rec: few }).reasons.join(' ')).toMatch(/only 100 sales were made of the 275/);

    const late = verdictOf({ catchUp: { caughtUp: false, seconds: 60, limitSeconds: 60 } });
    expect(late.verdict).toBe('degraded');
    expect(late.reasons.join(' ')).toMatch(/had not finished sending to HQ after 60 s/);
  });

  it('a failed check beats everything else, and a run that never sent traffic has no verdict', () => {
    const none = buildReport(input({ rec: Object.assign(new Recorder(), { startedAt: 1 }), status: 'stopped', trafficSeconds: 0 })).report;
    expect(none.verdict).toBeNull();
    expect(none.verdictReasons).toEqual(['no traffic was sent']);
    const failed = judge({ ...(buildReport(input()).report as Report), status: 'failed', error: 'HQ did not answer' });
    expect(failed).toEqual({ verdict: null, reasons: ['HQ did not answer'] });
  });

  it('a stopped run is judged on the traffic it actually made (it expected fewer sales)', () => {
    const rec = new Recorder();
    rec.startedAt = 1_000_000;
    for (let i = 0; i < 100; i++) rec.record('sale', 1 + (i % 2), 1_000_000 + i * 150, 10, 201, true);
    const { report } = buildReport(input({ rec, status: 'stopped', trafficSeconds: 20 }));
    expect(report.load.expectedSales).toBe(75); // 5 tills x 1 a second x (20 s - half the 10 s ramp)
    expect(report.verdict).toBe('pass');
  });
});
