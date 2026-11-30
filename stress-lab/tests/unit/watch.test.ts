import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config';
import { buildReport, judge } from '../../src/engine/report';
import { Recorder } from '../../src/engine/stats';
import { drift, parseProcessMemory, summarizeWatch, WATCH_EVERY_SECONDS, type WatchSample } from '../../src/engine/watch';

// The long-run watch (docs/20 §6): what a soak test looks at is what slowly gets worse, so the tests build a long run by hand and check that a steady one is left alone and each
// kind of drift is named.

/** A run of `minutes` with one sample every watch interval; `rss(name, t)` gives a program's memory and `wal(name, t)` its write-ahead file. */
function samples(
  minutes: number,
  rss: (name: string, t: number) => number,
  wal: (name: string, t: number) => number = () => 1,
  skip: (t: number) => boolean = () => false,
): WatchSample[] {
  const out: WatchSample[] = [];
  for (let t = 0; t <= minutes * 60; t += WATCH_EVERY_SECONDS) {
    if (skip(t)) continue;
    out.push({
      t,
      programs: Object.fromEntries(['hq', 'B01'].map((n) => [n, { rssMB: rss(n, t), dbMB: 100 + t / 600, walMB: wal(n, t) }])),
    });
  }
  return out;
}

describe('US-soak: reading the memory of the programs', () => {
  it('reads Windows (pid and bytes) and Unix (pid and kilobytes) the same way, and ignores everything else', () => {
    expect(parseProcessMemory('4120 52428800\r\n999 1048576\r\n')).toEqual({ 4120: 52_428_800, 999: 1_048_576 });
    expect(parseProcessMemory('  4120   51200\nnot a line\n', 1024)).toEqual({ 4120: 52_428_800 });
    expect(parseProcessMemory('')).toEqual({});
  });
});

describe('US-soak: a steady run and a drifting one', () => {
  it('a steady 3-hour run has no findings, and the table says what each program used', () => {
    const w = summarizeWatch(
      samples(180, (n, t) => (n === 'hq' ? 150 : 200) + Math.sin(t / 900) * 3),
      180 * 60,
      60,
    );
    expect(w.findings).toEqual([]);
    expect(w.pauses).toEqual([]);
    const b = w.programs.find((p) => p.name === 'B01')!;
    expect(b.rssBaselineMB).toBeGreaterThan(190);
    expect(b.rssEndMB).toBeLessThan(210);
    expect(Math.abs(b.rssGrowthPercent!)).toBeLessThan(5);
    expect(b.dbEndMB).toBeGreaterThan(b.dbStartMB!);
    expect(b.walMaxMB).toBe(1);
  });

  it('a program whose memory keeps growing is named, with before and after', () => {
    const w = summarizeWatch(
      samples(240, (n, t) => (n === 'B01' ? 200 + t / 20 : 150)),
      240 * 60,
      60,
    );
    expect(w.findings).toHaveLength(1);
    expect(w.findings[0]).toMatch(/^B01: memory grew from \d+(\.\d)? MB to \d+(\.\d)? MB/);
  });

  it('growth that is small in megabytes or in percent is not a finding (a bigger cache is not a leak)', () => {
    // 60 MB to 140 MB is more than 50% but under 150 MB; 1000 MB to 1400 MB is more than 150 MB but under 50%
    expect(
      summarizeWatch(
        samples(120, (n, t) => (n === 'B01' ? 60 + t / 90 : 150)),
        120 * 60,
        60,
      ).findings,
    ).toEqual([]);
    expect(
      summarizeWatch(
        samples(120, (n, t) => (n === 'B01' ? 1000 + t / 18 : 150)),
        120 * 60,
        60,
      ).findings,
    ).toEqual([]);
  });

  it('a write-ahead file that is never folded back is named', () => {
    const w = summarizeWatch(
      samples(
        120,
        () => 150,
        (n, t) => (n === 'hq' ? 5 + t / 20 : 1),
      ),
      120 * 60,
      60,
    );
    expect(w.findings.join(' ')).toMatch(/hq: the write-ahead file reached \d+(\.\d)? MB/);
  });

  it('a gap in the watch (the PC slept) is reported as a pause, not as the software', () => {
    const w = summarizeWatch(
      samples(
        120,
        () => 150,
        () => 1,
        (t) => t > 1800 && t < 3600,
      ),
      120 * 60,
      60,
    );
    expect(w.pauses).toHaveLength(1);
    expect(w.pauses[0]!.seconds).toBeGreaterThan(1500);
    expect(w.findings.join(' ')).toMatch(/stood still 1 time\(s\)/);
  });

  it('a run shorter than half an hour gets the table but no findings', () => {
    const w = summarizeWatch(
      samples(
        20,
        (n, t) => (n === 'B01' ? 100 + t : 150),
        () => 999,
      ),
      20 * 60,
      20,
    );
    expect(w.programs).toHaveLength(2);
    expect(w.findings).toEqual([]);
  });
});

describe('US-soak: the last stretch of sales against the first', () => {
  const ok = (p95: number) => ({ count: 5000, p95 });
  it('names a run that got much slower, and leaves noise alone', () => {
    expect(drift(ok(20), ok(25), 8 * 3600)).toBeNull();
    expect(drift(ok(20), ok(45), 8 * 3600)).toBeNull(); // twice as slow but only 25 ms more
    expect(drift(ok(20), ok(400), 8 * 3600)).toMatch(/p95 20 ms in the first stretch and 400 ms in the last/);
    expect(drift(ok(300), ok(500), 8 * 3600)).toBeNull(); // 67% slower is not twice
  });
  it('does not judge a short run or a thin window', () => {
    expect(drift(ok(20), ok(400), 600)).toBeNull();
    expect(drift({ count: 50, p95: 20 }, ok(400), 8 * 3600)).toBeNull();
  });
});

describe('US-soak: the report of a long run', () => {
  const longConfig = parseConfig({
    branches: [{ kind: 'sale', tills: 1 }],
    traffic: { durationSeconds: 7200, rampUpSeconds: 60, salesPerMinutePerTill: 60, backupEverySeconds: 600 },
  });
  const base = (ms: (second: number) => number, backups: { ok: boolean }[] = []) => {
    const rec = new Recorder();
    rec.startedAt = 0;
    for (let s = 0; s < 7200; s++) rec.record('sale', 1, s * 1000, ms(s), 201, true);
    backups.forEach((b, i) => rec.record('backup', 1, i * 600_000, 900, b.ok ? 201 : 500, b.ok));
    return rec;
  };
  const build = (rec: Recorder, watch: WatchSample[]) =>
    buildReport({
      id: '20261201-120000-abcd',
      name: 'soak',
      status: 'finished',
      config: longConfig,
      target: {
        branches: 1,
        saleBranches: 1,
        stockBranches: 0,
        tills: 1,
        servers: 2,
        salesPerSecond: 1,
        requestsPerSecond: 1,
        expectedSales: 7140,
        warnings: [],
      },
      startedAt: 0,
      finishedAt: 7_300_000,
      phases: [],
      rec,
      branches: [{ index: 1, code: 'B01', kind: 'sale', tills: 1 }],
      trafficSeconds: 7200,
      catchUp: { caughtUp: true, seconds: 2, limitSeconds: 60 },
      checks: [{ scope: 'B01', name: 'integrity', ok: true, detail: 'ok' }],
      system: [],
      sync: [],
      watch,
    }).report;

  it('a steady run with working backups passes, and carries the watch and the first-against-last figures', () => {
    const r = build(
      base(() => 12, [{ ok: true }, { ok: true }]),
      samples(120, () => 150),
    );
    expect(r.verdict).toBe('pass');
    expect(r.watch?.programs).toHaveLength(2);
    expect(r.drift).toMatchObject({ firstP95: 12, lastP95: 12, windowSeconds: 720 });
    expect(r.byOp.backup?.count).toBe(2);
  });

  it('a run whose sales slow down hour by hour is degraded, with the reason in words', () => {
    const r = build(
      base((s) => 10 + s / 10),
      samples(120, () => 150),
    );
    expect(r.verdict).toBe('degraded');
    expect(r.verdictReasons.join(' ')).toMatch(/sales got slower during the run/);
  });

  it('a failed backup during the traffic makes the run degraded', () => {
    const r = build(
      base(() => 12, [{ ok: true }, { ok: false }]),
      samples(120, () => 150),
    );
    expect(r.verdict).toBe('degraded');
    expect(r.verdictReasons.join(' ')).toMatch(/1 of 2 backups taken during the traffic failed/);
  });

  it('a leak is a reason, and a failed money check is still a failure first', () => {
    const leaking = samples(120, (n, t) => (n === 'B01' ? 200 + t / 10 : 150));
    expect(
      build(
        base(() => 12),
        leaking,
      ).verdict,
    ).toBe('degraded');
    const r = build(
      base(() => 12),
      leaking,
    );
    const failed = judge({ ...r, checks: [{ scope: 'B01', name: 'x', ok: false, detail: 'broken' }] });
    expect(failed.verdict).toBe('fail');
  });

  it('a report without a watch (an old one, a short stopped run) still reads', () => {
    expect(
      build(
        base(() => 12),
        [],
      ).watch,
    ).toBeNull();
  });
});
