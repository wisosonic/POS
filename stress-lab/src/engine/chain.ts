import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RunConfig } from '../config';
import { productsCsv, phoneOf } from './catalog';
import { call, pick, sleep, type Reply } from './http';
import { freePort, type ProcessManager } from './processes';
import type { Pricing, Product } from './workload';

// Building the chain of a run (docs/20 §1): HQ and every branch as a real process with its own data folder, connected the way a person connects them (a one-time
// code per branch), the catalog imported at HQ in one file and pulled by every branch through the real sync, and then for each sale branch its cashiers, its
// customers, one enrolled device token per till and one open register per till. Everything goes through the programs' own HTTP doors.

export class Aborted extends Error {
  constructor() {
    super('The run was stopped');
  }
}

export type Ctx = {
  /** The folder that holds `branch-server/` and `cloud-hq/`. */
  repo: string;
  /** This run's own folder for databases, uploads and backups (temp). */
  work: string;
  pm: ProcessManager;
  phase: (name: string, detail?: string) => void;
  /** Throws `Aborted` once a stop was asked for. */
  ensure: () => void;
  log: (message: string) => void;
};

/** A sign-in that stays valid: an access token lasts 15 minutes, so it is renewed every ten. */
export class Session {
  private token_ = '';
  private at = 0;
  /** The password is only here to sign in again; a Session is never written to a report, a log or an answer. */
  constructor(
    private readonly base: string,
    private readonly username: string,
    readonly password: string,
  ) {}

  async token(): Promise<string> {
    if (this.token_ && Date.now() - this.at < 10 * 60_000) return this.token_;
    const r = await call(this.base, 'POST', '/api/v1/auth/login', { body: { username: this.username, password: this.password } });
    const token = pick<string>(r.json, 'accessToken') ?? pick<string>(r.json, 'token');
    if (r.status !== 200 || !token)
      throw new Error(`could not sign in as ${this.username} at ${this.base}: ${r.status} ${r.text.slice(0, 160)}`);
    this.token_ = token;
    this.at = Date.now();
    return token;
  }
}

export type Till = { n: number; code: string; terminal: string; cashier: Session };
export type BranchHandle = {
  /** 1 to N, in the order of the configuration (HQ is 0 in the measurements). */
  index: number;
  code: string;
  kind: 'sale' | 'stock';
  url: string;
  dbPath: string;
  program: string;
  admin: Session;
  manager: Session | null;
  tills: Till[];
  credit: number[];
  regular: number[];
  pricing: Pricing;
};
export type Chain = {
  hq: { url: string; dbPath: string; staff: Session };
  branches: BranchHandle[];
  products: Product[];
  /** Secrets of this run: never written out. */
  secrets: string[];
};

const secret = () => randomBytes(18).toString('base64url');

function cli(cwd: string, script: string, args: string[], env: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--import', 'tsx', script, ...args], {
      cwd,
      env: { ...process.env, ALERT_WEBHOOK_URL: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('error', (e) => reject(new Error(`${script} could not be started in ${cwd}: ${e.message}`)));
    c.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${script} failed (${code}): ${out.split('\n').slice(-8).join('\n')}`)),
    );
  });
}

/** Run `fn` over `items`, at most `n` at a time. */
export async function pool<T>(items: readonly T[], n: number, fn: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i]!, i);
      }
    }),
  );
}

const must = (r: Reply, ok: number[], what: string): Reply => {
  if (!ok.includes(r.status)) throw new Error(`${what} failed (${r.status}): ${r.text.slice(0, 220)}`);
  return r;
};
async function until(ctx: Ctx, what: string, fn: () => Promise<boolean>, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    ctx.ensure();
    if (await fn()) return;
    await sleep(500);
  }
  throw new Error(`gave up waiting (${Math.round(ms / 1000)} s) for: ${what}`);
}

export async function buildChain(cfg: RunConfig, ctx: Ctx): Promise<Chain> {
  const secrets: string[] = [];
  const made = (s: string) => (secrets.push(s), s);
  const hqDir = join(ctx.repo, 'cloud-hq');
  const branchDir = join(ctx.repo, 'branch-server');

  // ---------------------------------------------------------------- HQ
  ctx.phase('starting-hq');
  const hqPort = await freePort();
  const hqUrl = `http://127.0.0.1:${hqPort}`;
  const hqDb = join(ctx.work, 'hq', 'data', 'hq.db');
  mkdirSync(join(ctx.work, 'hq', 'data'), { recursive: true });
  const hqPassword = made(secret());
  await cli(hqDir, 'src/cli/create-admin.ts', ['hqadmin', hqPassword], { DATABASE_PATH: hqDb });
  ctx.pm.start('hq', hqDir, ['src/index.ts'], {
    PORT: String(hqPort),
    DATABASE_PATH: hqDb,
    UPLOADS_DIR: join(ctx.work, 'hq', 'uploads'),
    // HQ's own nightly backup would otherwise land in the project's folder in a run that crosses 02:00: keep it inside this run's folder, like the branches'.
    BACKUP_DIR: join(ctx.work, 'hq', 'backups'),
    BACKUP_AT: '23:59',
    // A soak test takes a backup every half hour: keep the last few only, or the temp folder would fill up with sixteen copies of every growing database.
    BACKUP_KEEP: '3',
  });
  await ctx.pm.waitHealthy('hq', hqUrl, '/api/v1/healthz');
  ctx.ensure();
  const hqStaff = new Session(hqUrl, 'hqadmin', hqPassword);
  await hqStaff.token(); // the first sign-in; a wrong password would fail here, not later

  // ---------------------------------------------------------------- the catalog, at HQ, before any branch connects
  ctx.phase('loading-catalog', `${cfg.catalog.products} products`);
  const file = productsCsv(cfg.catalog.products, cfg.seed);
  const imported = must(
    await call(hqUrl, 'POST', '/api/v1/products/import', {
      token: await hqStaff.token(),
      body: { csv: file.csv, dryRun: false, createMissing: true },
      timeoutMs: 180_000,
    }),
    [200, 201],
    'the product import at HQ',
  );
  const importErrors = pick<number>(imported.json, 'summary', 'errors') ?? 0;
  if (importErrors > 0) throw new Error(`the product import had ${importErrors} problem row(s): ${imported.text.slice(0, 300)}`);

  // ---------------------------------------------------------------- the branches
  ctx.phase('starting-branches', `${cfg.branches.length} branches`);
  const branches: BranchHandle[] = [];
  for (const [i, b] of cfg.branches.entries()) {
    const index = i + 1;
    const code = `B${String(index).padStart(2, '0')}`;
    const dir = join(ctx.work, `branch-${index}`);
    mkdirSync(join(dir, 'data'), { recursive: true });
    const dbPath = join(dir, 'data', 'pos.db');
    const port = await freePort();
    const password = made(secret());
    branches.push({
      index,
      code,
      kind: b.kind,
      url: `http://127.0.0.1:${port}`,
      dbPath,
      program: `branch-${index}`,
      admin: new Session(`http://127.0.0.1:${port}`, 'admin', password),
      manager: null,
      tills: [],
      credit: [],
      regular: [],
      pricing: { rate: 90_000, lbpRounding: 5000 },
    });
  }
  // Their admins and their servers, a few at a time (each start compiles TypeScript and opens a database).
  await pool(branches, 4, async (b) => {
    ctx.ensure();
    const dir = join(ctx.work, b.program);
    await cli(branchDir, 'src/cli/create-admin.ts', ['admin', b.admin.password], { DATABASE_PATH: b.dbPath });
    ctx.pm.start(b.program, branchDir, ['src/index.ts'], {
      PORT: new URL(b.url).port,
      DATABASE_PATH: b.dbPath,
      // A backup at the hour the lab runs would be taken into the project's own folder otherwise; keep it inside this run's folder and out of the way.
      BACKUP_DIR: join(dir, 'backups'),
      BACKUP_AT: '23:59',
      BACKUP_KEEP: '3',
      UPLOADS_DIR: join(dir, 'uploads'),
      JWT_SECRET: made(secret() + secret()),
    });
    await ctx.pm.waitHealthy(b.program, b.url, '/api/v1/healthz');
  });

  // ---------------------------------------------------------------- connecting, the way a person does: HQ adds the branch, the branch is given its one-time code
  ctx.phase('connecting');
  const hqToken = await hqStaff.token();
  const hqIds = new Map<string, number>();
  for (const b of branches) {
    ctx.ensure();
    const made1 = must(
      await call(hqUrl, 'POST', '/api/v1/branches', { token: hqToken, body: { code: b.code, name: `Branch ${b.index}`, kind: b.kind } }),
      [201],
      `HQ adds ${b.code}`,
    );
    hqIds.set(b.code, pick<number>(made1.json, 'branch', 'id') ?? pick<number>(made1.json, 'id') ?? 0);
    must(
      await call(b.url, 'POST', '/api/v1/sync/connect', {
        token: await b.admin.token(),
        body: { url: hqUrl, code: pick<string>(made1.json, 'enrolCode') },
      }),
      [200],
      `${b.code} connects to HQ`,
    );
  }
  await until(
    ctx,
    'every branch is online with HQ',
    async () => {
      for (const b of branches)
        if (pick<string>(await call(b.url, 'GET', '/api/v1/sync/status', { token: await b.admin.token() }), 'json', 'state') !== 'online')
          return false;
      return true;
    },
    120_000,
  );

  // The catalog is pulled by every branch through the real sync: done when HQ says nothing is waiting for any of them.
  ctx.phase('loading-catalog', 'branches pulling the products');
  await until(
    ctx,
    'every branch has pulled the catalog',
    async () => {
      const r = await call(hqUrl, 'GET', '/api/v1/monitoring/branches', { token: await hqStaff.token() });
      const rows = pick<{ code: string; pendingChanges: number; lastPulledAt: string | null }[]>(r.json, 'branches') ?? [];
      return branches.every((b) => rows.some((x) => x.code === b.code && x.pendingChanges === 0 && x.lastPulledAt !== null));
    },
    Math.max(120_000, cfg.catalog.products * 40),
  );

  // ---------------------------------------------------------------- the tills of every sale branch
  ctx.phase('preparing-tills');
  const sale = branches.filter((b) => b.kind === 'sale');
  const productsFrom = sale[0]!;
  const products: Product[] = [];
  for (let cursor: number | null = 0; cursor !== null && products.length < cfg.catalog.products;) {
    ctx.ensure();
    const r = must(
      await call(productsFrom.url, 'GET', `/api/v1/products?limit=200&active=true${cursor ? `&cursor=${cursor}` : ''}`, {
        token: await productsFrom.admin.token(),
      }),
      [200],
      'listing products',
    );
    for (const p of pick<{ id: number; priceMinor: number; currency: 'USD' | 'LBP' }[]>(r.json, 'data') ?? [])
      if (p.priceMinor > 0) products.push({ id: p.id, priceMinor: p.priceMinor, currency: p.currency });
    cursor = pick<number | null>(r.json, 'nextCursor') ?? null;
  }
  if (products.length === 0) throw new Error('the branches have no products to sell');

  await pool(sale, 4, async (b) => {
    const cfgBranch = cfg.branches[b.index - 1]!;
    const admin = await b.admin.token();
    const rate = pick<number>(await call(b.url, 'GET', '/api/v1/exchange-rates/current', { token: admin }), 'json', 'rateLbpPerUsd');
    const rounding = pick<number>(await call(b.url, 'GET', '/api/v1/settings/public', { token: admin }), 'json', 'lbpRounding');
    b.pricing = { rate: rate ?? 90_000, lbpRounding: rounding ?? 5000 };

    const managerPassword = made(secret());
    must(
      await call(b.url, 'POST', '/api/v1/users', {
        token: admin,
        body: { username: 'manager', name: 'Manager', role: 'manager', password: managerPassword },
      }),
      [201],
      `${b.code}: the manager`,
    );
    b.manager = new Session(b.url, 'manager', managerPassword);

    const tills = Array.from({ length: cfgBranch.tills }, (_, k) => k + 1);
    const prepared: Till[] = [];
    await pool(tills, 6, async (n) => {
      ctx.ensure();
      const password = made(secret());
      const username = `cashier${n}`;
      must(
        await call(b.url, 'POST', '/api/v1/users', { token: admin, body: { username, name: `Cashier ${n}`, role: 'cashier', password } }),
        [201],
        `${b.code}: cashier ${n}`,
      );
      const code = `S${n}`;
      const t = must(
        await call(b.url, 'POST', '/api/v1/terminals', { token: admin, body: { name: `Till ${n}`, code } }),
        [201],
        `${b.code}: add till ${n}`,
      );
      const enrolled = must(
        await call(b.url, 'POST', '/api/v1/terminals/enrol', { token: admin, body: { code: pick<string>(t.json, 'enrolCode') } }),
        [200],
        `${b.code}: enrol till ${n}`,
      );
      const terminal = pick<string>(enrolled.json, 'token');
      if (!terminal) throw new Error(`${b.code}: till ${n} got no device token`);
      made(terminal);
      const cashier = new Session(b.url, username, password);
      await cashier.token();
      const opened = await call(b.url, 'POST', '/api/v1/registers/open', {
        token: await cashier.token(),
        terminal,
        body: {
          openingBalances: [
            { method: 'cash', currency: 'LBP', amount: 20_000_000 },
            { method: 'cash', currency: 'USD', amount: 200_000 },
          ],
        },
      });
      must(opened, [201], `${b.code}: open the register of till ${n}`);
      prepared.push({ n, code, terminal, cashier });
    });
    b.tills = prepared.sort((x, y) => x.n - y.n);

    // The seeded first till (T1) would keep the shop in its one-till mode: put it away once the real tills exist (the last active till cannot be switched off).
    const terminals =
      pick<{ id: number; code: string }[]>(await call(b.url, 'GET', '/api/v1/terminals', { token: admin }), 'json', 'data') ?? [];
    for (const t of terminals)
      if (t.code === 'T1')
        must(
          await call(b.url, 'PATCH', `/api/v1/terminals/${t.id}`, { token: admin, body: { active: false } }),
          [200],
          `${b.code}: switch off the seeded till`,
        );

    // Customers: one in five buys on account (a connected branch needs a phone for that, docs/15 §7.1).
    const customers = Array.from({ length: cfg.catalog.customers }, (_, k) => k);
    await pool(customers, 6, async (k) => {
      ctx.ensure();
      const r = await call(b.url, 'POST', '/api/v1/customers', {
        token: admin,
        body: { name: `Customer ${b.index}-${k + 1}`, phone: phoneOf(b.index, k) },
      });
      const id = pick<number>(r.json, 'id') ?? pick<number>(r.json, 'data', 'id');
      if (r.status === 201 && id) (k % 5 === 0 ? b.credit : b.regular).push(id);
    });
  });

  return { hq: { url: hqUrl, dbPath: hqDb, staff: hqStaff }, branches, products, secrets };
}
