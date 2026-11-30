import { z } from 'zod';

// The configuration of one run (docs/20-stress-lab.md §2). Checked here, on the server, with limits on every number: whatever the screen (or anyone on this PC)
// sends is never a path or a command, only numbers and a few words.

export const LIMITS = {
  branches: 12,
  tillsPerBranch: 60,
  tills: 200,
  products: 20_000,
  customers: 2000,
  durationSeconds: 172_800,
} as const;

const int = (min: number, max: number) => z.number().int().min(min).max(max);

const branch = z.strictObject({
  kind: z.enum(['sale', 'stock']),
  /** Only a sale branch has tills; a stock branch is a warehouse (docs/15 §3), so this is ignored for it. */
  tills: int(0, LIMITS.tillsPerBranch).default(0),
});

/** The share of sales by payment kind, in any units (they are used as weights). */
const mix = z.strictObject({
  cashExact: int(0, 100).default(38),
  cashChange: int(0, 100).default(22),
  usd: int(0, 100).default(8),
  walletSplit: int(0, 100).default(8),
  omt: int(0, 100).default(4),
  credit: int(0, 100).default(12),
});

export const runConfigSchema = z
  .strictObject({
    name: z.string().trim().max(80).optional(),
    branches: z
      .array(branch)
      .min(1)
      .max(LIMITS.branches)
      .default([
        { kind: 'sale', tills: 5 },
        { kind: 'sale', tills: 5 },
        { kind: 'sale', tills: 5 },
        { kind: 'stock', tills: 0 },
      ]),
    catalog: z
      .strictObject({
        products: int(20, LIMITS.products).default(3000),
        customers: int(0, LIMITS.customers).default(200),
      })
      .prefault({}),
    traffic: z
      .strictObject({
        durationSeconds: int(10, LIMITS.durationSeconds).default(120),
        rampUpSeconds: int(0, 600).default(20),
        /** How often one till makes a sale, on average (a busy real till makes 2 to 4 a minute). */
        salesPerMinutePerTill: z.number().min(0.1).max(1200).default(6),
        mix: mix.prefault({}),
        returnsPercent: z.number().min(0).max(20).default(1.5),
        /** A manager at each sale branch opens the dashboard this often, and an all-history report this often (0 = never). */
        managerDashboardEverySeconds: int(0, 600).default(10),
        managerReportEverySeconds: int(0, 600).default(45),
        /** HQ staff read the chain's reports this often (0 = never). */
        hqReadEverySeconds: int(0, 600).default(15),
        /** Every program takes a backup this often while the traffic goes on (0 = never): a backup under load is what a real shop does every night. */
        backupEverySeconds: int(0, 86_400).default(0),
      })
      .prefault({}),
    limits: z
      .strictObject({
        /** The most to wait, after the traffic stops, for every branch to finish sending to HQ. */
        drainSeconds: int(5, 600).default(60),
        /** Keep the databases after the run (they can be large). The logs are always kept. */
        keepData: z.boolean().default(false),
      })
      .prefault({}),
    /** Makes a run repeatable: the same seed gives the same products, customers and sequence of choices. */
    seed: int(1, 2_000_000_000).default(20261201),
  })
  .superRefine((c, ctx) => {
    const sale = c.branches.filter((b) => b.kind === 'sale');
    if (sale.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['branches'],
        message: 'At least one branch must be a sale branch (a stock branch has no tills)',
      });
    for (const [i, b] of c.branches.entries())
      if (b.kind === 'sale' && b.tills < 1)
        ctx.addIssue({ code: 'custom', path: ['branches', i, 'tills'], message: 'A sale branch needs at least one till' });
    const tills = c.branches.reduce((n, b) => n + (b.kind === 'sale' ? b.tills : 0), 0);
    if (tills > LIMITS.tills)
      ctx.addIssue({ code: 'custom', path: ['branches'], message: `At most ${LIMITS.tills} tills in all (this has ${tills})` });
    const weights = Object.values(c.traffic.mix).reduce((n, v) => n + v, 0);
    if (weights <= 0)
      ctx.addIssue({ code: 'custom', path: ['traffic', 'mix'], message: 'The payment mix needs at least one kind above zero' });
    if (c.traffic.rampUpSeconds >= c.traffic.durationSeconds)
      ctx.addIssue({ code: 'custom', path: ['traffic', 'rampUpSeconds'], message: 'The ramp-up must be shorter than the run' });
  })
  .transform((c) => ({ ...c, branches: c.branches.map((b) => (b.kind === 'stock' ? { ...b, tills: 0 } : b)) }));

export type RunConfig = z.output<typeof runConfigSchema>;
export type BranchConfig = RunConfig['branches'][number];

/** A configuration from anything: unknown keys are refused, missing ones take their default. Throws a ZodError the API turns into a 400. */
export function parseConfig(input: unknown): RunConfig {
  return runConfigSchema.parse(input ?? {});
}

export const defaultConfig = (): RunConfig => parseConfig({});

export type LoadPreview = {
  branches: number;
  saleBranches: number;
  stockBranches: number;
  tills: number;
  /** Servers started: HQ and every branch. */
  servers: number;
  salesPerSecond: number;
  /** All requests the generator sends, sales and reads. */
  requestsPerSecond: number;
  /** About how many sales the run will make. */
  expectedSales: number;
  warnings: string[];
};

/** What the configuration asks for, and what would be too much for this PC (every branch server is a real process, and the load generator shares the PC). */
export function previewLoad(c: RunConfig, machine: { cores: number; memoryGB: number }): LoadPreview {
  const sale = c.branches.filter((b) => b.kind === 'sale');
  const tills = sale.reduce((n, b) => n + b.tills, 0);
  const salesPerSecond = (tills * c.traffic.salesPerMinutePerTill) / 60;
  const t = c.traffic;
  const reads =
    sale.length *
      ((t.managerDashboardEverySeconds ? 1 / t.managerDashboardEverySeconds : 0) +
        (t.managerReportEverySeconds ? 1 / t.managerReportEverySeconds : 0)) +
    (t.hqReadEverySeconds ? 3 / t.hqReadEverySeconds : 0);
  const rampLoss = (t.rampUpSeconds / 2) * salesPerSecond; // sales not made while the tills are still joining
  const servers = 1 + c.branches.length;
  const warnings: string[] = [];
  const memoryNeedGB = (servers * 0.25 + 0.4) * (1 + c.catalog.products / 40_000);
  if (memoryNeedGB > machine.memoryGB * 0.6)
    warnings.push(
      `About ${memoryNeedGB.toFixed(1)} GB of memory for ${servers} servers is more than 60% of this PC's ${machine.memoryGB.toFixed(1)} GB.`,
    );
  if (servers > machine.cores * 1.5)
    warnings.push(
      `${servers} servers on ${machine.cores} cores: they will compete with each other and with the load generator, so the figures will say more about this PC than about the chain.`,
    );
  if (salesPerSecond / Math.max(1, sale.length) > 60)
    warnings.push(
      `${(salesPerSecond / sale.length).toFixed(0)} sales a second per branch is far beyond a real shop; a branch server gives way between 150 and 200 a second (docs/09).`,
    );
  if (c.catalog.products > 8000 && sale.length > 6)
    warnings.push('A large catalog on many branches makes the start slow: every branch pulls every product through the sync.');
  return {
    branches: c.branches.length,
    saleBranches: sale.length,
    stockBranches: c.branches.length - sale.length,
    tills,
    servers,
    salesPerSecond: Number(salesPerSecond.toFixed(2)),
    requestsPerSecond: Number((salesPerSecond * (1 + t.returnsPercent / 100) + reads).toFixed(2)),
    expectedSales: Math.max(0, Math.round(salesPerSecond * t.durationSeconds - rampLoss)),
    warnings,
  };
}
