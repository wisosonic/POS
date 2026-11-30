import { describe, expect, it } from 'vitest';
import { defaultConfig, LIMITS, parseConfig, previewLoad } from '../../src/config';
import { PRESETS } from '../../src/presets';

const machine = { cores: 12, memoryGB: 16 };
const bad = (input: unknown) => {
  try {
    parseConfig(input);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return null;
};

describe('the run configuration (docs/20 §2)', () => {
  it('has a default that is a real chain: three shops of five tills and a warehouse', () => {
    const c = defaultConfig();
    expect(c.branches.filter((b) => b.kind === 'sale')).toHaveLength(3);
    expect(c.branches.filter((b) => b.kind === 'stock')).toHaveLength(1);
    expect(c.traffic.durationSeconds).toBeGreaterThan(c.traffic.rampUpSeconds);
    expect(c.limits.keepData).toBe(false);
  });

  it('takes the default for anything left out, and keeps what was given', () => {
    const c = parseConfig({ branches: [{ kind: 'sale', tills: 7 }], traffic: { salesPerMinutePerTill: 3 } });
    expect(c.branches).toEqual([{ kind: 'sale', tills: 7 }]);
    expect(c.traffic.salesPerMinutePerTill).toBe(3);
    expect(c.traffic.durationSeconds).toBe(120); // untouched default inside a given section
    expect(c.catalog.products).toBe(3000);
  });

  it('a stock branch has no tills, whatever was typed', () => {
    const c = parseConfig({
      branches: [
        { kind: 'sale', tills: 2 },
        { kind: 'stock', tills: 9 },
      ],
    });
    expect(c.branches[1]).toEqual({ kind: 'stock', tills: 0 });
  });

  it('refuses what is not a chain: no sale branch, a sale branch with no till, too many tills, an empty mix, a ramp longer than the run', () => {
    expect(bad({ branches: [{ kind: 'stock' }] })).toMatch(/sale branch/);
    expect(bad({ branches: [{ kind: 'sale', tills: 0 }] })).toMatch(/at least one till/);
    expect(bad({ branches: Array.from({ length: 5 }, () => ({ kind: 'sale', tills: 50 })) })).toMatch(/200 tills/);
    expect(bad({ traffic: { mix: { cashExact: 0, cashChange: 0, usd: 0, walletSplit: 0, omt: 0, credit: 0 } } })).toMatch(/mix/);
    expect(bad({ traffic: { durationSeconds: 30, rampUpSeconds: 30 } })).toMatch(/ramp-up/);
  });

  it('every number has limits', () => {
    expect(bad({ branches: [] })).not.toBeNull();
    expect(bad({ branches: Array.from({ length: LIMITS.branches + 1 }, () => ({ kind: 'sale', tills: 1 })) })).not.toBeNull();
    expect(bad({ branches: [{ kind: 'sale', tills: LIMITS.tillsPerBranch + 1 }] })).not.toBeNull();
    expect(bad({ catalog: { products: LIMITS.products + 1 } })).not.toBeNull();
    expect(bad({ catalog: { products: 5 } })).not.toBeNull();
    expect(bad({ traffic: { durationSeconds: LIMITS.durationSeconds + 1 } })).not.toBeNull();
    expect(bad({ traffic: { salesPerMinutePerTill: 0 } })).not.toBeNull();
    expect(bad({ traffic: { salesPerMinutePerTill: 1e9 } })).not.toBeNull();
    expect(bad({ traffic: { durationSeconds: 1.5 } })).not.toBeNull();
    expect(bad({ traffic: { durationSeconds: '60' } })).not.toBeNull(); // a number, not text
    expect(bad({ limits: { drainSeconds: 1 } })).not.toBeNull();
  });

  it('refuses anything it does not know: nothing from outside is a path, a command or a setting the lab never had', () => {
    expect(bad({ command: 'calc.exe' })).not.toBeNull();
    expect(bad({ limits: { dataDir: 'C:\\Windows' } })).not.toBeNull();
    expect(bad({ branches: [{ kind: 'sale', tills: 1, path: '..' }] })).not.toBeNull();
    expect(bad({ branches: [{ kind: 'warehouse', tills: 1 }] })).not.toBeNull();
    expect(bad({ name: 'x'.repeat(81) })).not.toBeNull();
  });

  it('every preset is a valid configuration', () => {
    for (const [key, value] of Object.entries(PRESETS)) expect(() => parseConfig(value), key).not.toThrow();
  });
});

describe('what a configuration asks for (the preview the screen shows)', () => {
  it('counts tills, servers and the sales a second', () => {
    const c = parseConfig({
      branches: [{ kind: 'sale', tills: 10 }, { kind: 'sale', tills: 20 }, { kind: 'stock' }],
      traffic: { salesPerMinutePerTill: 6 },
    });
    const p = previewLoad(c, machine);
    expect(p).toMatchObject({ branches: 3, saleBranches: 2, stockBranches: 1, tills: 30, servers: 4 });
    expect(p.salesPerSecond).toBe(3); // 30 tills x 6 a minute
    expect(p.requestsPerSecond).toBeGreaterThan(p.salesPerSecond);
    expect(p.expectedSales).toBeGreaterThan(300);
    expect(p.expectedSales).toBeLessThan(360); // a little less than 3 x 120: the tills join over the ramp-up
  });

  it('warns when the chain is too much for this PC, and not when it is not', () => {
    expect(previewLoad(parseConfig({ branches: [{ kind: 'sale', tills: 2 }] }), machine).warnings).toEqual([]);
    const huge = parseConfig({ branches: Array.from({ length: 12 }, () => ({ kind: 'sale', tills: 10 })) });
    const w = previewLoad(huge, { cores: 4, memoryGB: 4 }).warnings.join(' ');
    expect(w).toMatch(/servers on 4 cores/);
    expect(w).toMatch(/memory/);
    const fast = parseConfig({ branches: [{ kind: 'sale', tills: 60 }], traffic: { salesPerMinutePerTill: 120 } });
    expect(previewLoad(fast, machine).warnings.join(' ')).toMatch(/far beyond a real shop/);
  });
});
