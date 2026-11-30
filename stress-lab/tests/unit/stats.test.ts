import { describe, expect, it } from 'vitest';
import { latencyOf, percentile, Recorder } from '../../src/engine/stats';
import { rng } from '../../src/engine/rng';

describe('percentiles', () => {
  it('nearest rank on an ascending list', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(v, 50)).toBe(50);
    expect(percentile(v, 95)).toBe(95);
    expect(percentile(v, 99)).toBe(99);
    expect(percentile(v, 100)).toBe(100);
    expect(percentile([7], 99)).toBe(7);
    expect(percentile([], 95)).toBe(0);
  });

  it('latencyOf sorts for you and rounds to a tenth', () => {
    expect(latencyOf([30, 10, 20])).toEqual({ count: 3, mean: 20, p50: 20, p95: 30, p99: 30, max: 30 });
    expect(latencyOf([])).toEqual({ count: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 });
  });
});

describe('the recorder', () => {
  const make = () => {
    const r = new Recorder();
    r.startedAt = 1_000_000;
    return r;
  };

  it('summarizes by kind and by branch, with the failures counted apart from the latencies', () => {
    const r = make();
    r.record('sale', 1, 1_000_100, 10, 201, true);
    r.record('sale', 1, 1_000_200, 20, 201, true);
    r.record('sale', 2, 1_000_300, 40, 201, true);
    r.record('sale', 2, 1_000_400, 9000, 500, false, 'boom');
    r.record('dashboard', 1, 1_000_500, 5, 200, true);
    expect(r.summarize({ op: 'sale' })).toMatchObject({ count: 4, ok: 3, failed: 1, max: 40 }); // a failure's time is not a latency
    expect(r.summarize({ op: 'sale', branch: 2 })).toMatchObject({ count: 2, ok: 1, failed: 1, statuses: { '201': 1, '500': 1 } });
    expect(r.summarize({ branch: 1 }).count).toBe(3);
    expect(r.summarize().count).toBe(5);
    expect(r.count).toBe(5);
  });

  it('groups the errors by kind and status, with the first example and a count', () => {
    const r = make();
    for (let i = 0; i < 3; i++) r.record('sale', 1, 1_000_000 + i, 5, 409, false, i === 0 ? 'REGISTER_CLOSED' : 'later');
    r.record('return', 1, 1_000_100, 5, 0, false, 'no answer in time');
    const e = r.errors();
    expect(e[0]).toEqual({ key: 'sale 409', count: 3, example: 'REGISTER_CLOSED' });
    expect(e[1]).toEqual({ key: 'return no answer', count: 1, example: 'no answer in time' });
  });

  it('draws one row a second, counting a request in the second it FINISHED', () => {
    const r = make();
    r.record('sale', 1, 1_000_000, 100, 201, true); // finishes at 0.1 s
    r.record('sale', 1, 1_000_900, 300, 201, true); // starts at 0.9 s, finishes at 1.2 s: second 1
    r.record('sale', 2, 1_001_100, 50, 500, false);
    const s = r.series('sale', [1, 2], 3);
    expect(s).toHaveLength(4);
    expect(s[0]!.byBranch[1]).toEqual({ ok: 1, failed: 0, p95: 100 });
    expect(s[1]!.byBranch[1]).toEqual({ ok: 1, failed: 0, p95: 300 });
    expect(s[1]!.byBranch[2]).toEqual({ ok: 0, failed: 1, p95: 0 });
    expect(s[3]!.byBranch[1]).toEqual({ ok: 0, failed: 0, p95: 0 });
  });

  it('says what finished recently, from the end of the list', () => {
    const r = make();
    for (let i = 0; i < 100; i++) r.record('sale', 1 + (i % 2), 1_000_000 + i * 100, 10, 201, i % 10 !== 0);
    const all = r.recent('sale', 5000, 1_000_000 + 10_000);
    expect(all.ok + all.failed).toBeGreaterThan(40);
    expect(all.ok + all.failed).toBeLessThan(60);
    expect(all.perSecond).toBeGreaterThan(5);
    const one = r.recent('sale', 5000, 1_000_000 + 10_000, 1);
    expect(one.ok + one.failed).toBeLessThan(all.ok + all.failed);
    expect(r.recent('return', 5000, 1_000_000 + 10_000)).toMatchObject({ ok: 0, failed: 0, perSecond: 0 });
  });
});

describe('the seeded generator', () => {
  it('repeats for the same seed, and a fork does not disturb its parent', () => {
    const a = rng(5);
    const b = rng(5);
    expect([a.next(), a.next(), a.next()]).toEqual([b.next(), b.next(), b.next()]);
    const parent = rng(9);
    const first = parent.next();
    const parent2 = rng(9);
    parent2.fork('till-1').next();
    expect(parent2.next()).toBe(first);
    expect(rng(9).fork('x').next()).not.toBe(rng(9).fork('y').next());
  });

  it('weighted picks follow the weights, and the exponential wait averages 1/rate', () => {
    const r = rng(11);
    let a = 0;
    for (let i = 0; i < 4000; i++)
      if (
        r.weighted([
          ['a', 3],
          ['b', 1],
        ] as const) === 'a'
      )
        a++;
    expect(a / 4000).toBeGreaterThan(0.7);
    expect(a / 4000).toBeLessThan(0.8);
    let sum = 0;
    for (let i = 0; i < 4000; i++) sum += r.exp(2);
    expect(sum / 4000).toBeGreaterThan(0.45);
    expect(sum / 4000).toBeLessThan(0.55);
  });
});
