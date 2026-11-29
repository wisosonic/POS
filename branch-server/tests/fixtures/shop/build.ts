import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { toReceiptName } from '@pos/shared';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../src/app';
import { hashPassword } from '../../../src/auth/password';
import { migrate } from '../../../src/db/migrate';
import { openDatabase, type Db } from '../../../src/db/open';
import { seedReference } from '../../../src/db/seed';
import { shopDayStart } from '../../../src/util/time';
import { computeCart } from '../../../shared/src/pricing';
import { rng } from '../../load/lib';
import { generateCatalog } from './catalog';
import { EXPENSE_TITLES } from './vocab';

// A realistic shop in ONE file (docs/09-load-test.md §7): thousands of products and a year of sales, made by the REAL server code, so every rule held
// while it was built (stock = ledger, customer balance = open sales, registers add up) and nothing here can drift from what the application does.
//
//   1. the catalog, customers, users and opening stock go in directly (they are setup, not history);
//   2. the history is made through the server's own routes (sales of every payment kind, returns, voids, customer payments, expenses, stock
//      deliveries, a register opened and counted every day), in memory, with `app.inject`;
//   3. SQLite writes its own clock into every row, so the history is made "now" and then moved back in time: each batch of rows is remembered by
//      row number and shifted to its simulated hour in one pass at the end (the append-only triggers are taken off for that pass and put back, and
//      this is a throwaway file: never do it to a real database).
//
// Bump SHOP_FIXTURE_VERSION when the generator changes what it produces, so a cached shop is made again.
export const SHOP_FIXTURE_VERSION = 1;

export type ShopOptions = {
  /** The database file to create (an existing file is replaced). */
  out: string;
  products?: number;
  customers?: number;
  /** How many shop days of history, ending yesterday. */
  days?: number;
  /** Sales on an ordinary day (weekends are busier, Sundays quieter). */
  salesPerDay?: number;
  seed?: number;
  /** The password of the `admin` user (otherwise a random one nobody knows: add an admin with `npm run create-admin`). */
  adminPassword?: string;
  log?: (message: string) => void;
};

export type ShopSummary = {
  file: string;
  products: number;
  customers: number;
  days: number;
  sales: number;
  returns: number;
  voids: number;
  customerPayments: number;
  expenses: number;
  stockDeliveries: number;
  seconds: number;
};

const HOUR_WEIGHTS: [hour: number, weight: number][] = [
  [8, 3],
  [9, 5],
  [10, 6],
  [11, 6],
  [12, 7],
  [13, 6],
  [14, 5],
  [15, 5],
  [16, 6],
  [17, 8],
  [18, 9],
  [19, 9],
  [20, 6],
  [21, 3],
];
/** Sunday .. Saturday. */
const WEEKDAY_FACTOR = [0.6, 0.9, 0.9, 0.95, 1.05, 1.3, 1.35];
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

type Reply = { status: number; json: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- answers are checked where they are used
type Sellable = { id: number; priceMinor: number; currency: 'USD' | 'LBP'; fractional: boolean };

/** Which tables hold time stamps, and which columns: the ones the shift pass moves. */
function timeColumns(db: Db): { table: string; cols: string[] }[] {
  const out: { table: string; cols: string[] }[] = [];
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'`)
    .all() as {
    name: string;
  }[];
  for (const { name } of tables) {
    const cols = (db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string; type: string }[])
      .filter((c) => c.type.toUpperCase().startsWith('TEXT') && (c.name === 'at' || c.name.endsWith('_at')))
      .map((c) => c.name);
    if (cols.length === 0) continue;
    try {
      db.prepare(`SELECT rowid FROM "${name}" LIMIT 0`); // a WITHOUT ROWID table cannot be moved by row number (the only one with a time, idempotency_keys, is emptied)
    } catch {
      continue;
    }
    out.push({ table: name, cols });
  }
  return out;
}

export async function buildShop(options: ShopOptions): Promise<ShopSummary> {
  const started = Date.now();
  const log = options.log ?? (() => undefined);
  const productsWanted = options.products ?? 8000;
  const customersWanted = options.customers ?? 600;
  const days = options.days ?? 365;
  const salesPerDay = options.salesPerDay ?? 80;
  const seed = options.seed ?? 20261129;
  const r = rng(seed);
  const out = options.out;

  mkdirSync(dirname(out), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) rmSync(out + suffix, { force: true });

  // ---------------------------------------------------------------- 1. setup, directly
  migrate(out);
  seedReference(out, { name: 'Fixture Market' });
  const catalog = generateCatalog({ products: productsWanted, customers: customersWanted, seed });
  const passwords = {
    admin: options.adminPassword ?? randomBytes(12).toString('base64url'),
    manager: randomBytes(12).toString('base64url'),
    cashier1: randomBytes(12).toString('base64url'),
    cashier2: randomBytes(12).toString('base64url'),
  };
  const hashes = {
    admin: await hashPassword(passwords.admin),
    manager: await hashPassword(passwords.manager),
    cashier1: await hashPassword(passwords.cashier1),
    cashier2: await hashPassword(passwords.cashier2),
  };
  const now = Date.now();
  const firstDay = shopDayStart(new Date(now - days * DAY_MS));
  const catalogTime = firstDay.getTime() - 30 * DAY_MS; // the shop's own setup (users, catalog, customers) dates from a month before the history

  const setup = openDatabase(out);
  const creditCustomers: number[] = [];
  const regularCustomers: number[] = [];
  try {
    setup
      .transaction(() => {
        const user = setup.prepare('INSERT INTO users (username, name, role, password_hash) VALUES (?, ?, ?, ?)');
        user.run('admin', 'Shop Admin', 'admin', hashes.admin);
        user.run('manager', 'Shop Manager', 'manager', hashes.manager);
        user.run('cashier1', 'Cashier Morning', 'cashier', hashes.cashier1);
        user.run('cashier2', 'Cashier Evening', 'cashier', hashes.cashier2);

        const idOf = (table: string, names: string[]) => {
          const ins = setup.prepare(`INSERT INTO ${table} (name) VALUES (?)`);
          return new Map(names.map((n) => [n, Number(ins.run(n).lastInsertRowid)]));
        };
        const categories = idOf('categories', catalog.categories);
        const brands = idOf('brands', catalog.brands);
        const suppliers = idOf('suppliers', catalog.suppliers);
        const units = new Map(
          (setup.prepare('SELECT id, name FROM units').all() as { id: number; name: string }[]).map((u) => [u.name, u.id]),
        );
        const warehouse = (setup.prepare('SELECT id FROM warehouses ORDER BY id LIMIT 1').get() as { id: number }).id;

        const insertProduct = setup.prepare(
          `INSERT INTO products (name, receipt_name, barcode, cost_minor, price_minor, currency, category_id, brand_id, unit_id, supplier_id,
                               stock_alert_milli, active)
         VALUES (@name, @receiptName, @barcode, @cost, @price, @currency, @categoryId, @brandId, @unitId, @supplierId, @alert, @active)`,
        );
        const insertLevel = setup.prepare('INSERT INTO stock_levels (product_id, warehouse_id, qty_milli) VALUES (?, ?, ?)');
        const insertMovement = setup.prepare(
          `INSERT INTO stock_movements (product_id, warehouse_id, qty_milli_delta, reason, ref_type, note)
         VALUES (?, ?, ?, 'adjustment', 'opening', 'opening stock (generated shop)')`,
        );
        for (const p of catalog.products) {
          const id = Number(
            insertProduct.run({
              name: p.name,
              receiptName: toReceiptName({ name: p.name }),
              barcode: p.barcode,
              cost: p.costMinor,
              price: p.priceMinor,
              currency: p.currency,
              categoryId: categories.get(p.category) ?? null,
              brandId: p.brand ? (brands.get(p.brand) ?? null) : null,
              unitId: units.get(p.unit) ?? null,
              supplierId: suppliers.get(p.supplier) ?? null,
              alert: p.alertMilli,
              active: p.active ? 1 : 0,
            }).lastInsertRowid,
          );
          if (p.stockMilli !== 0) {
            insertLevel.run(id, warehouse, p.stockMilli);
            insertMovement.run(id, warehouse, p.stockMilli);
          }
        }
        const insertCustomer = setup.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)');
        for (const c of catalog.customers) {
          const id = Number(insertCustomer.run(c.name, c.phone).lastInsertRowid);
          (c.onCredit ? creditCustomers : regularCustomers).push(id);
        }
      })
      .immediate();
  } finally {
    setup.close();
  }
  log(`catalog: ${catalog.products.length} products, ${catalog.customers.length} customers`);

  // ---------------------------------------------------------------- 2. the history, through the real routes
  const app: FastifyInstance = await buildApp({
    databasePath: out,
    logger: false,
    reports: { worker: false },
    sync: { catalogGate: false, enabled: false },
  });
  await app.ready();

  const call = async (
    method: 'GET' | 'POST',
    url: string,
    token: string | undefined,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    let json: unknown = null;
    try {
      json = res.json();
    } catch {
      /* no body */
    }
    return { status: res.statusCode, json };
  };
  const tokens = new Map<string, { token: string; at: number }>();
  const tokenOf = async (user: keyof typeof passwords): Promise<string> => {
    const cached = tokens.get(user);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.token; // an access token lasts 15 minutes
    const res = await call('POST', '/auth/login', undefined, { username: user, password: passwords[user] });
    if (res.status !== 200) throw new Error(`the generator could not sign in as ${user}: ${res.status} ${JSON.stringify(res.json)}`);
    tokens.set(user, { token: res.json.accessToken as string, at: Date.now() });
    return res.json.accessToken as string;
  };
  const must = (res: Reply, ok: number[], what: string): Reply => {
    if (!ok.includes(res.status)) throw new Error(`${what} was refused (${res.status}): ${JSON.stringify(res.json)}`);
    return res;
  };

  const reader = openDatabase(out);
  const timeTables = timeColumns(reader);
  const markStmts = timeTables.map((t) => reader.prepare(`SELECT COALESCE(MAX(rowid), 0) AS m FROM "${t.table}"`));
  const marks = (): number[] => markStmts.map((s) => (s.get() as { m: number }).m);
  const leftovers: string[] = [];
  type Shift = { from: number[]; to: number[]; seconds: number };
  const shifts: Shift[] = [];
  const closeFixups: { sessionId: number; closedAt: number }[] = [];
  const historyStartedAt = Date.now() - 60_000; // anything that still carries a time after this, once the history is moved, was not moved
  // Everything that exists before the first sale (migrations, users, catalog, customers) is moved to a month before the history.
  shifts.push({ from: timeTables.map(() => 0), to: marks(), seconds: (Date.now() - catalogTime) / 1000 });
  /** Run something now and remember that its rows belong to `target`. */
  const at = async (target: number, fn: () => Promise<void>) => {
    const from = marks();
    const realStart = Date.now();
    await fn();
    shifts.push({ from, to: marks(), seconds: (realStart - target) / 1000 });
  };

  // What can be sold, most popular first (a few hundred products make most of the sales).
  const sellables: Sellable[] = (
    reader
      .prepare(
        `SELECT p.id, p.price_minor AS priceMinor, p.currency, u.fractional FROM products p LEFT JOIN units u ON u.id = p.unit_id WHERE p.active = 1 AND p.price_minor > 0`,
      )
      .all() as { id: number; priceMinor: number; currency: 'USD' | 'LBP'; fractional: number | null }[]
  ).map((p) => ({ id: p.id, priceMinor: p.priceMinor, currency: p.currency, fractional: p.fractional === 1 }));
  for (let i = sellables.length - 1; i > 0; i--) {
    const j = r.int(0, i);
    [sellables[i], sellables[j]] = [sellables[j]!, sellables[i]!];
  }
  const cumulative: number[] = [];
  let acc = 0;
  sellables.forEach((_, i) => cumulative.push((acc += 1 / Math.pow(i + 8, 0.95))));
  const pickProduct = (): Sellable => {
    const x = r.next() * acc;
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return sellables[lo]!;
  };

  const rate = (
    reader.prepare('SELECT rate_lbp_per_usd AS rate FROM exchange_rates ORDER BY effective_from DESC LIMIT 1').get() as { rate: number }
  ).rate;
  const rounding = (reader.prepare('SELECT lbp_rounding AS r FROM store_settings WHERE id = 1').get() as { r: number }).r;
  const CART_SIZES = [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 6, 7, 8];
  const KG_QTY = ['0.25', '0.5', '0.5', '0.75', '1', '1', '1.5', '2'];

  type Made = { body: object; key: string; cashOnly: boolean };
  const makeSale = (): Made => {
    for (;;) {
      const wanted = r.pick(CART_SIZES);
      const chosen: Sellable[] = [];
      for (let guard = 0; chosen.length < wanted && guard < 50; guard++) {
        const p = pickProduct();
        if (!chosen.includes(p)) chosen.push(p);
      }
      const lines = chosen.map((p) => ({ p, qty: p.fractional ? r.pick(KG_QTY) : String(r.next() < 0.7 ? 1 : r.int(2, 6)) }));
      const cart = computeCart({
        rate,
        lbpRounding: rounding,
        lines: lines.map((l) => ({ unitPrice: { amount: l.p.priceMinor, currency: l.p.currency }, qty: l.qty })),
      });
      const total = cart.totalLbp;
      if (total < 1000) continue;
      const roll = r.int(1, 100);
      let variant: 'cash-exact' | 'cash-change' | 'usd-change' | 'split-wallet' | 'omt-exact' | 'credit' =
        roll <= 38
          ? 'cash-exact'
          : roll <= 60
            ? 'cash-change'
            : roll <= 68
              ? 'usd-change'
              : roll <= 76
                ? 'split-wallet'
                : roll <= 80
                  ? 'omt-exact'
                  : 'credit';
      const cash = (amount: number) => ({ method: 'cash', currency: 'LBP', amount });
      const wallet = Math.floor(total / 2 / 1000) * 1000;
      const onAccount = Math.floor((total * 0.4) / 1000) * 1000;
      if (variant === 'split-wallet' && wallet < 1000) variant = 'cash-exact';
      if (variant === 'credit' && (onAccount < 1000 || onAccount >= total || creditCustomers.length === 0)) variant = 'cash-exact';
      let payments: object[];
      let customerId: number | undefined;
      switch (variant) {
        case 'cash-change':
          payments = [cash(total + r.pick([5000, 10_000, 50_000]))];
          break;
        case 'usd-change':
          payments = [{ method: 'cash', currency: 'USD', amount: Math.ceil((total * 100) / rate) + 100 }];
          break;
        case 'split-wallet':
          payments = [{ method: 'whish', currency: 'LBP', amount: wallet }, cash(total - wallet)];
          break;
        case 'omt-exact':
          payments = [{ method: 'omt', currency: 'LBP', amount: total }];
          break;
        case 'credit':
          customerId = r.pick(creditCustomers);
          payments = [cash(onAccount)];
          break;
        default:
          payments = [cash(total)];
      }
      // One sale in ten names a registered customer even when it is paid in full (a regular who gives a phone number).
      if (!customerId && regularCustomers.length > 0 && r.next() < 0.1) customerId = r.pick(regularCustomers);
      return {
        key: randomUUID(),
        cashOnly: variant === 'cash-exact' && !customerId,
        body: {
          clientSaleId: randomUUID(),
          ...(customerId ? { customerId } : {}),
          items: lines.map((l, i) => ({ productId: l.p.id, qty: l.qty, unitPriceLbp: cart.lines[i]!.unitPriceLbp })),
          payments,
        },
      };
    }
  };

  const counts = { sales: 0, returns: 0, voids: 0, customerPayments: 0, expenses: 0, stockDeliveries: 0 };
  const saleItems = reader.prepare('SELECT id, qty_milli, line_total_lbp FROM sale_items WHERE sale_id = ? ORDER BY id LIMIT 1');

  /** A batch of sales at the till, now and then followed by a return or a void of one of them (a manager does those: they need approval otherwise). */
  const sellBatch = async (count: number, cashier: 'cashier1' | 'cashier2') => {
    const till = await tokenOf(cashier);
    const manager = await tokenOf('manager');
    for (let i = 0; i < count; i++) {
      const made = makeSale();
      const res = must(await call('POST', '/sales', till, made.body, { 'idempotency-key': made.key }), [201], 'a sale');
      counts.sales++;
      const saleId = res.json.id as number;
      const roll = r.next();
      if (made.cashOnly && roll < 0.025) {
        const line = saleItems.get(saleId) as { id: number; qty_milli: number; line_total_lbp: number } | undefined;
        if (line && line.line_total_lbp >= 1000) {
          must(
            await call(
              'POST',
              '/returns',
              manager,
              {
                saleId,
                items: [{ saleItemId: line.id, qty: String(line.qty_milli / 1000) }],
                reason: 'Customer changed their mind',
                refund: { method: 'cash', currency: 'LBP', amount: line.line_total_lbp },
              },
              { 'idempotency-key': randomUUID() },
            ),
            [201],
            'a return',
          );
          counts.returns++;
        }
      } else if (roll > 0.995) {
        must(
          await call('POST', `/sales/${saleId}/void`, manager, { reason: 'Rung up twice' }, { 'idempotency-key': randomUUID() }),
          [200, 201],
          'a void',
        );
        counts.voids++;
      }
    }
  };

  const openRegister = async () => {
    const t = await tokenOf('cashier1');
    must(
      await call('POST', '/registers/open', t, {
        openingBalances: [
          { method: 'cash', currency: 'LBP', amount: 10_000_000 },
          { method: 'cash', currency: 'USD', amount: 50_000 },
        ],
      }),
      [201],
      'opening the register',
    );
  };
  const closeRegister = async (closedAt: number) => {
    const m = await tokenOf('manager');
    const cur = must(await call('GET', '/registers/current', m), [200], 'reading the register');
    const running = cur.json.balances as { method: string; currency: string; expected: number }[];
    const counted = running.map((b) => {
      // Most days the drawer is exactly right; now and then a few thousand off.
      const off = r.next() < 0.85 ? 0 : (r.next() < 0.5 ? -1 : 1) * (b.currency === 'USD' ? r.int(1, 5) * 100 : r.int(1, 20) * 1000);
      return { method: b.method, currency: b.currency, amount: Math.max(0, b.expected + off) };
    });
    const closed = must(
      await call('POST', `/registers/${cur.json.id}/close`, m, { countedBalances: counted }),
      [200],
      'closing the register',
    );
    // The server stamps a close when it happens, on a row that already exists (so the row-number shift would put it next to the OPENING): set it by hand.
    closeFixups.push({ sessionId: cur.json.id as number, closedAt });
    // The running figures the server kept all day must equal the figures it rebuilds from every row when closing.
    for (const b of closed.json.balances as { method: string; currency: string; expected: number }[]) {
      const was = running.find((x) => x.method === b.method && x.currency === b.currency);
      if (was && was.expected !== b.expected)
        throw new Error(`register drift on ${b.method}/${b.currency}: ran ${was.expected}, rebuilt ${b.expected}`);
    }
  };
  const customerPayments = async () => {
    const t = await tokenOf('cashier2');
    const owing = reader.prepare('SELECT id, balance_lbp FROM customers WHERE balance_lbp > 0 ORDER BY id').all() as {
      id: number;
      balance_lbp: number;
    }[];
    for (const c of owing.slice(0, r.int(4, 14))) {
      const part = Math.floor((c.balance_lbp * (0.4 + 0.6 * r.next())) / 1000) * 1000;
      if (part < 1000) continue;
      must(
        await call(
          'POST',
          `/customers/${c.id}/payments`,
          t,
          { method: 'cash', currency: 'LBP', amount: Math.min(part, c.balance_lbp) },
          { 'idempotency-key': randomUUID() },
        ),
        [200, 201],
        'a customer payment',
      );
      counts.customerPayments++;
    }
  };
  const expense = async () => {
    const m = await tokenOf('manager');
    must(
      await call('POST', '/expenses', m, {
        title: r.pick(EXPENSE_TITLES),
        amountMinor: r.int(4, 80) * 25_000,
        currency: 'LBP',
        payFrom: { method: 'cash' },
      }),
      [200, 201],
      'an expense',
    );
    counts.expenses++;
  };
  const restock = async () => {
    const m = await tokenOf('manager');
    const low = reader
      .prepare(
        `SELECT p.id, u.fractional AS f FROM products p LEFT JOIN units u ON u.id = p.unit_id
         LEFT JOIN stock_levels l ON l.product_id = p.id
         WHERE p.active = 1 AND COALESCE(l.qty_milli, 0) < MAX(COALESCE(p.stock_alert_milli, 0), 8000) ORDER BY COALESCE(l.qty_milli, 0) LIMIT 250`,
      )
      .all() as { id: number; f: number | null }[];
    for (const p of low) {
      must(
        await call('POST', '/stock/adjustments', m, {
          productId: p.id,
          qtyDelta: p.f === 1 ? String(r.int(20, 60)) : String(r.int(60, 200)),
          reason: 'Delivery received (generated shop)',
        }),
        [200, 201],
        'a stock delivery',
      );
      counts.stockDeliveries++;
    }
  };

  const pickTime = () => {
    let x = r.next() * HOUR_WEIGHTS.reduce((s, [, w]) => s + w, 0);
    for (const [hour, w] of HOUR_WEIGHTS) if ((x -= w) < 0) return hour * HOUR_MS + r.int(0, 3599) * 1000;
    return 12 * HOUR_MS;
  };

  for (let k = days; k >= 1; k--) {
    const day = shopDayStart(new Date(now - k * DAY_MS)).getTime();
    const weekday = new Date(day + 12 * HOUR_MS).getUTCDay();
    const total = Math.max(1, Math.round(salesPerDay * (WEEKDAY_FACTOR[weekday] ?? 1) * (0.85 + 0.3 * r.next())));
    const events: { t: number; run: () => Promise<void> }[] = [];
    if (weekday === 1) events.push({ t: day + 7.5 * HOUR_MS, run: restock });
    events.push({ t: day + 7.8 * HOUR_MS, run: openRegister });
    const times = Array.from({ length: total }, pickTime).sort((a, b) => a - b);
    for (let i = 0; i < times.length; i += 6) {
      const n = Math.min(6, times.length - i);
      const t = times[i]!;
      events.push({ t: day + t, run: () => sellBatch(n, t < 15 * HOUR_MS ? 'cashier1' : 'cashier2') });
    }
    for (let e = r.int(1, 3); e > 0; e--) events.push({ t: day + pickTime(), run: expense });
    if (weekday === 5 || weekday === 6) events.push({ t: day + 17 * HOUR_MS + r.int(0, 3600) * 1000, run: customerPayments });
    events.push({ t: day + 22.3 * HOUR_MS, run: () => closeRegister(day + 22.3 * HOUR_MS) });
    events.sort((a, b) => a.t - b.t);
    for (const e of events) await at(e.t, e.run);
    if (k % 30 === 0 || k === 1) log(`day ${days - k + 1} of ${days}: ${counts.sales} sales so far`);
  }

  reader.close();
  await app.close();

  // ---------------------------------------------------------------- 3. move the history back in time
  log(`moving ${shifts.length} batches of rows to their own hours...`);
  const db = openDatabase(out);
  try {
    const triggers = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY rowid`).all() as {
      name: string;
      sql: string;
    }[];
    const fmt = `'%Y-%m-%dT%H:%M:%fZ'`;
    const updates = timeTables.map((t) =>
      db.prepare(
        `UPDATE "${t.table}" SET ${t.cols.map((c) => `"${c}" = strftime(${fmt}, "${c}", @by)`).join(', ')} WHERE rowid > @a AND rowid <= @b`,
      ),
    );
    db.transaction(() => {
      for (const t of triggers) db.exec(`DROP TRIGGER "${t.name}"`);
      for (const s of shifts)
        timeTables.forEach((_, ti) => {
          if (s.to[ti]! > s.from[ti]!)
            updates[ti]!.run({ by: `${s.seconds >= 0 ? '-' : '+'}${Math.abs(s.seconds).toFixed(3)} seconds`, a: s.from[ti], b: s.to[ti] });
        });
      const fix = db.prepare('UPDATE register_sessions SET closed_at = ? WHERE id = ?');
      for (const f of closeFixups) fix.run(new Date(f.closedAt).toISOString(), f.sessionId);
      for (const t of triggers) db.exec(t.sql);
    }).immediate();
    // Whatever still carries a time from the moment of generation was written outside every batch: only the sign-ins may (their rows are "today").
    const startIso = new Date(historyStartedAt).toISOString();
    for (const t of timeTables) {
      if (t.table === 'refresh_tokens' || t.table === 'login_attempts') continue;
      for (const c of t.cols) {
        const where = t.table === 'audit_log' ? ` AND action NOT LIKE 'auth.%'` : '';
        const n = (db.prepare(`SELECT COUNT(*) AS n FROM "${t.table}" WHERE "${c}" >= ?${where}`).get(startIso) as { n: number }).n;
        if (n > 0) leftovers.push(`${t.table}.${c}: ${n} row(s)`);
      }
    }
    const after = (db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'`).get() as { n: number }).n;
    if (after !== triggers.length) throw new Error(`the triggers were not all put back (${after} of ${triggers.length})`);
    // One self-contained file, like a backup.
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('journal_mode = DELETE');
  } finally {
    db.close();
  }
  for (const suffix of ['-wal', '-shm']) rmSync(out + suffix, { force: true });

  if (leftovers.length > 0)
    throw new Error(
      `some rows were not moved back in time (written outside a batch): ${leftovers.join('; ')}. Fix the generator or allow them on purpose.`,
    );

  return {
    file: out,
    products: catalog.products.length,
    customers: catalog.customers.length,
    days,
    ...counts,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}
