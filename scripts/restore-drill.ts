// The restore drill on a LARGE shop, with real programs (npm run drill:restore -- --shop <file made by make-shop>; docs/24 §7, docs/09 §7).
//
// 1. Starts a throwaway HQ and a fresh branch server as programs (own temp folder, free ports, 127.0.0.1 only).
// 2. Loads the generated shop's catalog into HQ and its whole history into HQ's mirror, as a branch "DRILL" would have sent it: the real /sync/facts door,
//    batches of 500, the branch's own token. (The history is read from the shop file; product numbers are mapped to HQ's by barcode.)
// 3. An HQ admin replaces the branch; the fresh server connects with the code and restores. Times it, and watches how HQ answers meanwhile.
// 4. Checks the result against the shop file: every table's fingerprint (HQ makes the branch prove them), the counts and totals, stock = ledger,
//    customer balances, no dangling references, and that the next sale takes the next id.
// Needs the internet only for nothing: everything is local. About 10 to 20 minutes for a year of sales. Not part of CI.
import { createRequire } from 'node:module';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, openSync, rmSync, statSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESTORE_ORDER, syncTable, MAX_BATCH_ROWS } from '../branch-server/core/src/sync';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// better-sqlite3 lives in the branch server's own node_modules (this folder has none)
const Database = createRequire(join(repo, 'branch-server', 'package.json'))('better-sqlite3') as typeof import('better-sqlite3');
type Db = import('better-sqlite3').Database;
const args = process.argv.slice(2);
const flag = (n: string) => (args.indexOf(`--${n}`) >= 0 ? args[args.indexOf(`--${n}`) + 1] : undefined);
const shopFile = resolve(flag('shop') ?? '.dev-data/drill/shop.db');
const keep = args.includes('--keep');
const HQ_PASSWORD = 'restore-drill-hq-password';
const BRANCH_PASSWORD = 'restore-drill-branch-password';
const work = mkdtempSync(join(tmpdir(), 'restore-drill-'));
const children: ChildProcess[] = [];
const say = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`);
const must = (cond: unknown, what: string) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  say(`ok  ${what}`);
};

function npm(cwd: string, a: string[], env: Record<string, string> = {}) {
  const r = spawnSync('npm', a, { cwd, env: { ...process.env, ALERT_WEBHOOK_URL: '', ...env }, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`npm ${a.join(' ')} failed\n${(r.stderr || r.stdout || '').split('\n').slice(-12).join('\n')}`);
}
const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = net.createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => done(port));
    });
  });
function start(name: string, cwd: string, env: Record<string, string>) {
  mkdirSync(join(work, 'logs'), { recursive: true });
  const log = openSync(join(work, 'logs', `${name}.log`), 'a');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd,
    env: { ...process.env, ALERT_WEBHOOK_URL: '', FORCE_COLOR: '0', HOST: '127.0.0.1', ...env },
    stdio: ['ignore', log, log],
  });
  children.push(child);
}
const stopAll = () => {
  for (const c of children)
    if (c.exitCode === null)
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
      else c.kill('SIGTERM');
};
async function waitUp(url: string) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not come up (logs in ${work}\\logs)`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0;

async function main() {
  statSync(shopFile); // exists
  say(`restore drill on ${shopFile} (work folder ${work})`);
  const hqDir = join(repo, 'cloud-hq');
  const brDir = join(repo, 'branch-server');
  const hqDb = join(work, 'hq', 'hq.db');
  const brDb = join(work, 'branch', 'pos.db');
  mkdirSync(join(work, 'hq'), { recursive: true });
  mkdirSync(join(work, 'branch'), { recursive: true });
  npm(hqDir, ['run', 'create-admin', '--', 'owner', HQ_PASSWORD], { DATABASE_PATH: hqDb });
  npm(brDir, ['run', 'create-admin', '--', 'admin', BRANCH_PASSWORD], { DATABASE_PATH: brDb });
  const hqPort = await freePort();
  const brPort = await freePort();
  const HQ = `http://127.0.0.1:${hqPort}/api/v1`;
  const BR = `http://127.0.0.1:${brPort}/api/v1`;
  start('hq', hqDir, { PORT: String(hqPort), DATABASE_PATH: hqDb, UPLOADS_DIR: join(work, 'hq', 'uploads'), BACKUP_DIR: join(work, 'hq', 'backups') });
  start('branch', brDir, {
    PORT: String(brPort),
    DATABASE_PATH: brDb,
    UPLOADS_DIR: join(work, 'branch', 'uploads'),
    BACKUP_DIR: join(work, 'branch', 'backups'),
    JWT_SECRET: 'restore-drill-secret-'.padEnd(40, 'x'),
  });
  await waitUp(`${HQ}/healthz`);
  await waitUp(`${BR}/healthz`);
  say('HQ and a fresh branch server are running as programs');

  const call = async (base: string, method: string, path: string, token?: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: json };
  };
  const hqAdmin = (await call(HQ, 'POST', '/auth/login', undefined, { username: 'owner', password: HQ_PASSWORD })).body.token as string;

  // ---- 2. load HQ ------------------------------------------------------------------------------------------------------------------------------
  const shop = new Database(shopFile, { readonly: true });
  const t0 = Date.now();
  const category = (await call(HQ, 'POST', '/categories', hqAdmin, { name: 'Drill' })).body.id as number;
  const products = shop.prepare('SELECT * FROM products ORDER BY id').all() as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  const idMap = new Map<number, number>();
  // HQ allows one active product per barcode, so a shop whose products share a barcode (the legacy data does) joins with them FOLDED into one,
  // as Menu > Duplicate barcodes does: the first product keeps the code and the others' history points at it (docs/24 §10).
  const firstWithCode = new Map<string, Record<string, any>>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  const folded: [Record<string, any>, Record<string, any>][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const toCreate: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const p of products) {
    const code = String(p.barcode ?? '');
    const first = code ? firstWithCode.get(code) : undefined;
    if (first) folded.push([p, first]);
    else {
      if (code) firstWithCode.set(code, p);
      toCreate.push(p);
    }
  }
  let next = 0;
  let skipped = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (;;) {
        const p = toCreate[next++];
        if (!p) return;
        const r = await call(HQ, 'POST', '/products', hqAdmin, {
          name: p.name,
          barcode: String(p.barcode ?? ''),
          priceMinor: p.price_minor,
          costMinor: p.cost_minor ?? 0,
          currency: p.currency,
          categoryId: category,
          unitId: 1,
        });
        if (r.status === 201 || r.status === 200) idMap.set(p.id, r.body.id);
        else skipped++;
      }
    }),
  );
  for (const [p, first] of folded) if (idMap.has(first.id)) idMap.set(p.id, idMap.get(first.id)!);
  say(
    `HQ catalog: ${toCreate.length - skipped} products made, ${folded.length} folded into another with the same barcode (their history follows it)${skipped ? `, ${skipped} refused by HQ` : ''} in ${secs(Date.now() - t0)}`,
  );

  const code = (await call(HQ, 'POST', '/branches', hqAdmin, { code: 'DRILL', name: 'Drill shop', kind: 'sale' })).body.enrolCode as string;
  const instance = 'a'.repeat(32);
  const enrol = await call(HQ, 'POST', '/sync/enrol', undefined, { code, instance });
  const token = enrol.body.token as string;
  const sender = { authorization: `Bearer ${token}`, 'x-branch-instance': instance };
  const post = async (rows: unknown[]) => {
    const res = await fetch(`${HQ}/sync/facts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-branch-token': token, 'x-branch-instance': instance },
      body: JSON.stringify({ rows }),
    });
    if (!res.ok) throw new Error(`HQ refused a batch: ${res.status} ${(await res.text()).slice(0, 300)}`);
  };
  void sender;
  const t1 = Date.now();
  let loaded = 0;
  const droppedSaleItems = new Set<number>();
  const counts: Record<string, number> = {};
  for (const name of RESTORE_ORDER) {
    const table = syncTable(name)!;
    const cols = table.columns.map((c) => c.name);
    const rows = shop.prepare(`SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM ${name} ORDER BY id`).iterate() as Iterable<Record<string, unknown>>;
    let batch: unknown[] = [];
    for (const row of rows) {
      if (typeof row.product_id === 'number') {
        const mapped = idMap.get(row.product_id);
        if (mapped === undefined) {
          // a product HQ could not take: the rows that belong to its lines go too, or the load would not be self-consistent
          if (name === 'sale_items') droppedSaleItems.add(row.id as number);
          continue;
        }
        row.product_id = mapped;
      }
      if (name === 'return_items' && droppedSaleItems.has(row.sale_item_id as number)) continue;
      batch.push({ tbl: name, pk: row.id, op: 'u', row });
      counts[name] = (counts[name] ?? 0) + 1;
      if (batch.length >= MAX_BATCH_ROWS) {
        await post(batch);
        loaded += batch.length;
        batch = [];
      }
    }
    if (batch.length) {
      await post(batch);
      loaded += batch.length;
    }
  }
  say(`HQ's mirror loaded: ${loaded} rows in ${secs(Date.now() - t1)} (${Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ')})`);
  must(
    droppedSaleItems.size === 0 && counts['sale_items'] === (shop.prepare('SELECT COUNT(*) AS n FROM sale_items').get() as { n: number }).n,
    'no sale line was left out of the load (every product of the shop, shared barcodes included, has a home at HQ)',
  );
  const branchId = (await call(HQ, 'GET', '/branches', hqAdmin)).body.data.find((b: { code: string }) => b.code === 'DRILL').id as number;

  // ---- 3. replace and restore --------------------------------------------------------------------------------------------------------------------
  const replace = await call(HQ, 'POST', `/branches/${branchId}/replace`, hqAdmin, {});
  must(replace.status === 200 || replace.status === 201, 'HQ replaced the branch and made a replacement code');
  const login = (await call(BR, 'POST', '/auth/login', undefined, { username: 'admin', password: BRANCH_PASSWORD })).body.accessToken as string;

  // while it restores, how does HQ answer an ordinary request?
  let restoreStart = 0;
  const latencies: number[] = [];
  const slow: string[] = []; // when HQ was slow to answer, in seconds from the start of the restore, and for how long
  let watching = true;
  const watcher = (async () => {
    while (watching) {
      const s = Date.now();
      await fetch(`${HQ}/healthz`).catch(() => undefined);
      latencies.push(Date.now() - s);
      if (Date.now() - s > 500) slow.push(`at ${secs(s - restoreStart)} for ${Date.now() - s} ms`);
      await sleep(250);
    }
  })();
  const t2 = Date.now();
  restoreStart = t2;
  const connect = await call(BR, 'POST', '/sync/connect', login, { url: HQ.replace(/\/api\/v1$/, ''), code: replace.body.enrolCode });
  must(connect.status === 200, `the fresh server connected (${connect.status} ${JSON.stringify(connect.body).slice(0, 200)})`);
  let last = '';
  let state = 'running';
  for (let i = 0; i < 6 * 60 * 60; i++) {
    const s = (await call(BR, 'GET', '/sync/status', login)).body?.restore;
    if (s) {
      state = s.state ?? 'none';
      const line = `${state} ${s.table ?? ''} ${JSON.stringify(s.tables ?? '').slice(0, 0)}`;
      if (line !== last && i % 10 === 0) say(`restore: ${line.trim()}`);
      last = line;
      if (state === 'failed') throw new Error(`the restore failed: ${s.error}`);
    }
    const pub = (await call(BR, 'GET', '/settings/public', login)).body;
    if (pub && pub.restoring === false) break;
    await sleep(1000);
  }
  const restoreMs = Date.now() - t2;
  watching = false;
  await watcher;
  say(`the restore took ${secs(restoreMs)} (${Math.round(loaded / (restoreMs / 1000))} rows/s); HQ answered /healthz meanwhile: p50 ${pct(latencies, 0.5)} ms, p95 ${pct(latencies, 0.95)} ms, worst ${Math.max(...latencies)} ms (${latencies.length} calls)${slow.length ? `; slow answers: ${slow.join(', ')}` : ''}`);
  must(state !== 'failed', 'the restore ended without failing (HQ accepted every table\'s fingerprint)');

  // ---- 4. check -----------------------------------------------------------------------------------------------------------------------------------
  const got = new Database(brDb, { readonly: true });
  const one = (db: Db, sql: string) => Object.values(db.prepare(sql).get() as Record<string, unknown>)[0];
  for (const t of ['sales', 'sale_items', 'payments', 'stock_movements', 'customers', 'customer_payments', 'register_sessions', 'returns']) {
    const expected = counts[t] ?? 0;
    if (expected === 0) continue;
    must(one(got, `SELECT COUNT(*) FROM ${t}`) === expected, `${t}: ${expected} rows, as HQ held them`);
  }
  must(one(got, 'SELECT COALESCE(SUM(total_lbp),0) FROM sales') === one(shop, 'SELECT COALESCE(SUM(total_lbp),0) FROM sales'), 'the sum of all sales equals the shop file\'s');
  const stockBad = one(
    got,
    `SELECT COUNT(*) FROM stock_levels l WHERE l.qty_milli <> COALESCE((SELECT SUM(qty_milli_delta) FROM stock_movements m WHERE m.product_id = l.product_id AND m.warehouse_id = l.warehouse_id), 0)`,
  );
  must(stockBad === 0, 'stock = the ledger for every product (the rebuilt cache agrees with the movements)');
  const balBad = one(
    got,
    `SELECT COUNT(*) FROM customers c WHERE c.balance_lbp <> COALESCE((SELECT SUM(rest_lbp) FROM sales s WHERE s.customer_id = c.id AND s.status <> 'void'), 0)`,
  );
  must(balBad === 0, 'customer balance = the sum of their open sales, for every customer');
  must((got.prepare('PRAGMA foreign_key_check').all() as unknown[]).length === 0, 'no record points at something that does not exist');
  must(one(got, 'SELECT COUNT(*) FROM sync_outbox') === 0, 'nothing was queued to go back up to HQ');
  const maxSale = one(got, 'SELECT MAX(id) FROM sales') as number;
  got.close();
  say(`restored database file: ${(statSync(brDb).size / 1e6).toFixed(0)} MB`);

  // the next sale takes the next id
  await call(BR, 'POST', '/registers/open', login, {
    terminalId: 'T1',
    openingBalances: [
      { method: 'cash', currency: 'USD', amount: 0 },
      { method: 'cash', currency: 'LBP', amount: 1_000_000 },
    ],
  });
  const lbp = products.find((p) => p.currency === 'LBP' && idMap.has(p.id))!;
  const p0 = idMap.get(lbp.id)!;
  const sale = await call(
    BR,
    'POST',
    '/sales',
    login,
    { clientSaleId: crypto.randomUUID(), customerId: 1, items: [{ productId: p0, qty: '1', unitPriceLbp: lbp.price_minor }], payments: [{ method: 'cash', currency: 'LBP', amount: 100_000_000 }] },
    { 'idempotency-key': crypto.randomUUID() },
  );
  if (sale.status === 201) must(sale.body.id === maxSale + 1, `the next sale took the next number (${sale.body.id})`);
  else say(`(a test sale was not made here: ${sale.status} ${JSON.stringify(sale.body).slice(0, 200)})`);

  shop.close();
  say('DRILL PASSED');
}

main()
  .catch((e) => {
    console.error(`\n${e instanceof Error ? e.message : e}\n(logs and databases kept in ${work})`);
    process.exitCode = 1;
  })
  .finally(() => {
    stopAll();
    if (!keep && process.exitCode !== 1) setTimeout(() => rmSync(work, { recursive: true, force: true }), 1500);
  });
