// The online shop under load, with REAL servers (npm run test:market-load). docs/22 §11, P9d.
//
// Starts a throwaway HQ, a branch server with stock and the marketplace as programs (own temp folder, free ports, 127.0.0.1 only), then, over HTTP:
//   A. 60 customers create accounts at once (each solves the sign-up puzzle).
//   B. A crowd browses: 25 virtual people, 30 requests each, over the zones, categories, catalog pages and searches.
//   C. An order burst for ONE scarce product (40 in stock) from 60 customers, every order sent twice at the same moment (a double tap): exactly 40 orders
//      may exist, nobody gets a half answer, and the shelf the shop shows afterwards is empty.
//   D. A mixed burst of 150 more orders over many products with retried requests: every order once, the totals HQ worked out are right.
// It checks: no server error (5xx), no oversell, no duplicate order, every figure HQ priced equals the catalog's, and says the response times. It prints
// them; the ceilings it enforces are generous (this is one PC running four programs), so a failure means something really broke. About two minutes.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HQ_PASSWORD = 'market-load-hq-password';
const BRANCH_PASSWORD = 'market-load-branch-password';
const POW_BITS = 12; // a real shop uses 16; 12 keeps 60 sign-ups quick while still doing the work
const work = mkdtempSync(join(tmpdir(), 'market-load-'));
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const must = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  checks.push(what);
  console.log(`  ok  ${what}`);
};

function npm(cwd, args, env = {}) {
  const r = spawnSync('npm', args, { cwd, env: { ...process.env, ALERT_WEBHOOK_URL: '', ...env }, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`npm ${args.join(' ')} failed in ${cwd}\n${(r.stderr || r.stdout || '').split('\n').slice(-12).join('\n')}`);
}
const freePort = () =>
  new Promise((done, fail) => {
    const s = net.createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
function start(name, cwd, env) {
  mkdirSync(join(work, 'logs'), { recursive: true });
  const log = openSync(join(work, 'logs', `${name}.log`), 'a');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd, env: { ...process.env, ALERT_WEBHOOK_URL: '', FORCE_COLOR: '0', HOST: '127.0.0.1', ...env }, stdio: ['ignore', log, log] });
  children.push(child);
}
const stopAll = () => {
  for (const c of children) {
    if (c.exitCode !== null) continue;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    else c.kill('SIGTERM');
  }
};
const tail = (name) => {
  try {
    return readFileSync(join(work, 'logs', `${name}.log`), 'utf8').split('\n').filter((l) => l && !/"msg":"(incoming request|request completed)"/.test(l)).slice(-12).join('\n');
  } catch {
    return '';
  }
};
async function waitUp(name, url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not yet */
    }
    await sleep(500);
  }
  throw new Error(`${name} did not come up\n${tail(name)}`);
}
async function until(what, fn, tries = 60, every = 1000) {
  for (let i = 0; i < tries; i++) {
    const r = await Promise.resolve(fn()).catch(() => false);
    if (r) return r;
    await sleep(every);
  }
  throw new Error(`gave up waiting for: ${what}`);
}

/** One request, timed. Never throws: a network failure is a status 0. */
async function call(method, url, { token, body, headers = {} } = {}) {
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, body: json, ms: performance.now() - t0 };
  } catch {
    return { status: 0, body: null, ms: performance.now() - t0 };
  }
}
const pct = (xs, p) => {
  if (xs.length === 0) return 0;
  const a = [...xs].sort((x, y) => x - y);
  return Math.round(a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)]);
};
const stats = (name, runs) => {
  const ms = runs.map((r) => r.ms);
  const errors = runs.filter((r) => r.status === 0 || r.status >= 500).length;
  console.log(`  ${name.padEnd(34)} n=${String(runs.length).padStart(4)}  p50 ${String(pct(ms, 50)).padStart(5)} ms  p95 ${String(pct(ms, 95)).padStart(5)} ms  p99 ${String(pct(ms, 99)).padStart(5)} ms  server errors ${errors}`);
  return { name, n: runs.length, p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99), errors };
};
async function many(n, concurrency, fn) {
  const out = new Array(n);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, n) }, async () => {
      while (next < n) {
        const i = next++;
        out[i] = await fn(i);
      }
    }),
  );
  return out;
}
const zeroBits = (h) => {
  let bits = 0;
  for (const b of h) {
    if (b === 0) bits += 8;
    else return bits + Math.clz32(b) - 24;
  }
  return bits;
};
const solve = (c) => {
  for (let counter = 0; ; counter++) if (zeroBits(createHash('sha256').update(`${c.id}.${counter}`).digest()) >= c.bits) return { ...c, counter };
};

async function main() {
  const hqDir = join(repo, 'cloud-hq');
  const brDir = join(repo, 'branch-server');
  const mkDir = join(repo, 'marketplace');
  for (const d of ['hq', 'branch', 'market']) mkdirSync(join(work, d), { recursive: true });
  const hqDb = join(work, 'hq', 'hq.db');
  const brDb = join(work, 'branch', 'pos.db');
  npm(hqDir, ['run', 'create-admin', '--', 'owner', HQ_PASSWORD], { DATABASE_PATH: hqDb });
  npm(brDir, ['run', 'create-admin', '--', 'admin', BRANCH_PASSWORD], { DATABASE_PATH: brDb });
  const [hqPort, brPort, mkPort] = [await freePort(), await freePort(), await freePort()];
  const HQ = `http://127.0.0.1:${hqPort}`;
  const BR = `http://127.0.0.1:${brPort}`;
  const SHOP = `http://127.0.0.1:${mkPort}/api/v1`;
  start('hq', hqDir, { PORT: String(hqPort), DATABASE_PATH: hqDb, UPLOADS_DIR: join(work, 'hq', 'uploads'), MAX_OPEN_ORDERS: '100' });
  start('branch', brDir, {
    PORT: String(brPort),
    DATABASE_PATH: brDb,
    UPLOADS_DIR: join(work, 'branch', 'uploads'),
    BACKUP_DIR: join(work, 'branch', 'backups'),
    JWT_SECRET: 'market-load-secret-'.padEnd(40, 'x'),
  });
  await waitUp('hq', `${HQ}/api/v1/healthz`);
  await waitUp('branch', `${BR}/api/v1/healthz`);

  // ---- the chain: a rate, 30 products, a connected shop with stock, an area, the shop's program linked
  const hqToken = (await call('POST', `${HQ}/api/v1/auth/login`, { body: { username: 'owner', password: HQ_PASSWORD } })).body.token;
  const hq = (method, path, body) => call(method, `${HQ}/api/v1${path}`, { token: hqToken, body });
  await hq('POST', '/exchange-rates', { rateLbpPerUsd: 90000 });
  const cats = [(await hq('POST', '/categories', { name: 'Pantry' })).body.id, (await hq('POST', '/categories', { name: 'Drinks' })).body.id];
  const products = [];
  for (let i = 0; i < 30; i++) {
    const body = i === 0 ? { name: 'Scarce item', priceMinor: 10000, currency: 'LBP', categoryId: cats[0] } : { name: `Item ${String(i).padStart(2, '0')} ${i % 2 ? 'tea' : 'rice'}`, priceMinor: i % 3 === 0 ? 150 : 5000 + i * 100, currency: i % 3 === 0 ? 'USD' : 'LBP', categoryId: cats[i % 2] };
    products.push({ ...body, id: (await hq('POST', '/products', body)).body.id });
  }
  const made = (await hq('POST', '/branches', { code: 'LD1', name: 'Load shop', kind: 'sale' })).body;
  const brToken = (await call('POST', `${BR}/api/v1/auth/login`, { body: { username: 'admin', password: BRANCH_PASSWORD } })).body.accessToken;
  must((await call('POST', `${BR}/api/v1/sync/connect`, { token: brToken, body: { url: HQ, code: made.enrolCode } })).status === 200, 'the shop connected to HQ');
  await until('the products to reach the shop', async () => (await call('GET', `${BR}/api/v1/stock?limit=200`, { token: brToken })).body?.data?.length >= 30);
  for (const [i, p] of products.entries())
    await call('POST', `${BR}/api/v1/stock/adjustments`, { token: brToken, body: { productId: p.id, qtyDelta: i === 0 ? '40' : '1000', reason: 'load test stock' } });
  const code = (await hq('POST', '/online/link/code', {})).body.code;
  const zone = (await hq('POST', '/online/zones', { name: 'Everywhere', branchId: made.branch.id, feeLbp: 50000, minOrderLbp: 0 })).body.id;
  start('market', mkDir, { PORT: String(mkPort), DATABASE_PATH: join(work, 'market', 'market.db'), HQ_URL: HQ, HQ_MARKET_CODE: code, PULL_SECONDS: '5', POW_BITS: String(POW_BITS) });
  await waitUp('market', `${SHOP}/healthz`);
  await until('the catalog to reach the online shop', async () => {
    const r = await call('GET', `${SHOP}/catalog?zone=${zone}&limit=60`);
    return r.body?.total === 30 && r.body.data.find((p) => p.name === 'Scarce item')?.availableMilli === 40000;
  }, 40, 1500);
  console.log('\nthe chain is up: 30 products, the scarce one has 40 in stock\n');

  const results = [];
  // ---- A. sign-ups
  const signups = await many(60, 20, async (i) => {
    const ch = (await call('GET', `${SHOP}/auth/challenge`)).body.challenge;
    const t0 = performance.now();
    const solution = solve(ch);
    const solveMs = performance.now() - t0;
    const r = await call('POST', `${SHOP}/auth/signup`, { body: { name: `Customer ${i}`, phone: `03 ${String(500000 + i)}`, password: 'load-test-password', challenge: solution } });
    return { ...r, token: r.body?.token, solveMs };
  });
  results.push(stats('A. sign-up (account + hash)', signups));
  must(signups.every((s) => s.status === 201), 'all 60 sign-ups worked');
  console.log(`     the puzzle (${POW_BITS} bits) took a customer's computer about ${Math.round(signups.reduce((n, s) => n + s.solveMs, 0) / signups.length)} ms here`);

  // ---- B. browsing
  const paths = [
    () => `/zones`,
    () => `/categories?zone=${zone}`,
    () => `/catalog?zone=${zone}&limit=30`,
    () => `/catalog?zone=${zone}&limit=30&offset=30`,
    () => `/catalog?zone=${zone}&q=${['tea', 'rice', 'item', 'scarce'][Math.floor(Math.random() * 4)]}`,
    () => `/catalog?zone=${zone}&category=${Math.random() < 0.5 ? 1 : 2}`,
  ];
  const browse = await many(750, 25, async () => call('GET', `${SHOP}${paths[Math.floor(Math.random() * paths.length)]()}`));
  results.push(stats('B. browsing the catalog', browse));
  must(browse.every((b) => b.status === 200), 'every one of 750 browsing requests was answered');

  // ---- C. the burst for the scarce item: every order sent twice at the same moment
  const order = (i, productId, qty, key) =>
    call('POST', `${SHOP}/orders`, { token: signups[i].token, headers: { 'Idempotency-Key': key }, body: { zoneId: zone, address: `Street ${i}, building ${i}`, lines: [{ productId, qty }] } });
  const scarceId = products[0].id;
  const burst = await many(60, 60, async (i) => {
    const key = `burst-key-${String(i).padStart(4, '0')}`;
    const [a, b] = await Promise.all([order(i, scarceId, '1', key), order(i, scarceId, '1', key)]); // a double tap
    return { a, b };
  });
  const burstRuns = burst.flatMap((x) => [x.a, x.b]);
  results.push(stats('C. order burst, double-tapped', burstRuns));
  const created = burst.filter((x) => [x.a, x.b].some((r) => r.status === 201 || r.status === 200)).length;
  const refused = burst.filter((x) => [x.a, x.b].every((r) => r.status === 409)).length;
  must(burstRuns.every((r) => [200, 201, 409].includes(r.status)), 'every answer was an order, a replay or "not enough stock": no server error, no half answer');
  must(created === 40, `exactly 40 customers got the 40 items in stock (${created})`);
  must(refused === 20, 'the other 20 were told it is no longer available');
  must(burst.filter((x) => x.a.status === 201 || x.b.status === 201).every((x) => [x.a, x.b].filter((r) => r.status === 201).length === 1), 'a double tap made ONE order, never two');
  // the shop's own copy of the catalog catches up within a pull (a few seconds): then the scarce item is gone from the shelf it shows
  await until('the online shop to show the scarce item gone', async () => {
    const r = await call('GET', `${SHOP}/catalog?zone=${zone}&q=scarce`);
    return r.body.data.length === 0 || r.body.data[0].availableMilli === 0;
  }, 20, 1000);
  checks.push('the shelf the online shop shows is empty after the burst');
  console.log('  ok  the shelf the online shop shows is empty after the burst');

  // ---- D. a mixed burst over many products, with retries
  const mixed = await many(150, 40, async (i) => {
    const who = i % 60;
    const p = products[1 + (i % 29)];
    const key = `mixed-key-${String(i).padStart(4, '0')}`;
    const first = await order(who, p.id, String(1 + (i % 3)), key);
    const retry = first.status === 201 && i % 5 === 0 ? await order(who, p.id, String(1 + (i % 3)), key) : null; // a retried request after a "lost answer"
    return { first, retry, p, qty: 1 + (i % 3) };
  });
  results.push(stats('D. mixed orders (+ retries)', mixed.flatMap((m) => [m.first, m.retry].filter(Boolean))));
  must(mixed.every((m) => m.first.status === 201), 'all 150 mixed orders were taken (the open-order limit is raised for this run)');
  must(mixed.filter((m) => m.retry).every((m) => m.retry.status === 200 && m.retry.body.replayed === true && m.retry.body.order.id === m.first.body.order.id), 'every retried request returned the same order, not a new one');
  // the prices HQ worked out: goods + 50,000 delivery, rounded to 5,000
  let priced = true;
  for (const m of mixed) {
    const unit = m.p.currency === 'USD' ? Math.round((m.p.priceMinor * 90000) / 100) : m.p.priceMinor;
    const subtotal = unit * m.qty;
    const total = Math.round((subtotal + 50000) / 5000) * 5000;
    if (m.first.body.order.totalLbp !== total) priced = false;
  }
  must(priced, 'every figure HQ priced equals the catalog price x quantity + delivery, rounded');

  // ---- the books
  const hqOrders = (await hq('GET', '/online/orders?limit=200')).body.data;
  must(hqOrders.length === 190, `HQ holds exactly 190 orders: 40 for the scarce item and 150 mixed (${hqOrders.length})`);
  const ids = new Set(hqOrders.map((o) => o.id));
  must(ids.size === hqOrders.length, 'no order is listed twice');
  const log = readFileSync(join(work, 'logs', 'market.log'), 'utf8');
  must(!log.includes('load-test-password') && !log.includes('Street 1,'), 'the online shop log holds no password and no address');

  console.log('\nresponse times (ms), one PC running HQ, a shop, the online shop and this script:');
  const slowest = (name) => results.find((r) => r.name.startsWith(name));
  must(results.every((r) => r.errors === 0), 'no server error anywhere');
  must(slowest('B.').p95 < 1500, `browsing p95 is under 1.5 s (${slowest('B.').p95} ms)`);
  must(slowest('C.').p95 < 8000 && slowest('D.').p95 < 8000, `order p95 is under 8 s (${slowest('C.').p95} and ${slowest('D.').p95} ms)`);
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error(`\n${e instanceof Error ? e.message : e}\n\n--- HQ log\n${tail('hq')}\n--- branch log\n${tail('branch')}\n--- market log\n${tail('market')}`);
} finally {
  stopAll();
  await sleep(1500);
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* the system cleans the temp folder later */
  }
}
console.log(failed ? '\nmarket load: FAILED' : `\nmarket load: ${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
