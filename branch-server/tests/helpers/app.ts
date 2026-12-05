import request from 'supertest';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// buildApp is created in milestone M1 (see docs/plan.md). The database layer already exists.
import { buildApp, type BuildOptions } from '../../src/app';
import type { Database } from '@pos/core/adapter';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { MIGRATIONS_DIR, migrate } from '../../src/db/migrate';
import { seedTestData, seedTestDataQ, type Seed } from '../../src/db/seed-test';
import { openTestDatabase, testServers } from './databases';
import type { ReceiptPrinter } from '../../src/modules/printing/driver';

export type TestCtx = {
  http: ReturnType<typeof request>;
  /** The address the test server listens on, for a test that needs a real client (the print agent). */
  url: string;
  seed: Seed;
  /** The throwaway database file (SQLite only: on another engine there is no file to open; use `db`). */
  databasePath: string;
  /** The running app's database through the adapter: how a test looks inside on EVERY engine (`await c.db.one(sql, [params])`). */
  db: Database;
  /** Every route the server registered (method and URL pattern). */
  routes: { method: string; url: string }[];
  login: (role: 'cashier' | 'manager' | 'admin') => Promise<string>;
  openRegister: (token: string) => Promise<{ id: number }>;
  newSaleBody: (over?: Record<string, unknown>) => Record<string, unknown>;
  /** The running app, for a test that needs to look inside it (for instance how many screens are listening for live updates). */
  app: FastifyInstance;
  close: () => Promise<void>;
};

/**
 * The engine the tests run on: SQLite unless `POS_TEST_ENGINE` is `postgres`, `mysql` or `mariadb` (then the throwaway server from
 * `npm run dev:databases -- start` is used: each context gets a database of its own on it, made and dropped here).
 */
export const TEST_ENGINE = (process.env.POS_TEST_ENGINE ?? 'sqlite') as 'sqlite' | 'postgres' | 'mysql' | 'mariadb';

/** Each context gets its own throwaway database (a SQLite file, or a database on the test server), so test files cannot affect each other. */
export async function startCtx(
  options: {
    printer?: ReceiptPrinter;
    backup?: BuildOptions['backup'];
    webDist?: string;
    logStream?: BuildOptions['logStream'];
    restart?: () => void;
    /** Tests run reports on the server's own thread (vitest cannot load TypeScript inside a worker); one test turns the worker on. */
    reports?: BuildOptions['reports'];
    /** The loop that keeps the branch in touch with HQ stays off in tests; a test that exercises it turns it on. */
    sync?: BuildOptions['sync'];
    /** A cashier counts the drawer blind by default (the shop's setting). Most tests read a cashier's expected figures, so they start with it off. */
    blindCount?: boolean;
  } = {},
): Promise<TestCtx> {
  const dir = mkdtempSync(join(tmpdir(), 'pos-it-'));
  const databasePath = join(dir, 'pos.db');
  let database: Database | undefined;
  let dropDatabase: () => Promise<void> = async () => undefined;
  let seed: Seed;
  if (TEST_ENGINE === 'sqlite') {
    migrate(databasePath);
    seed = await seedTestData(databasePath); // 3 users (one per role), rate 90000, products below, Walk-In customer id 1
  } else {
    const opened = await openTestDatabase(TEST_ENGINE, await testServers());
    database = opened.db;
    dropDatabase = opened.cleanup;
    await migrateDatabase(database, migrationsDirFor(MIGRATIONS_DIR, database.engine));
    seed = await seedTestDataQ(database);
  }
  const app = await buildApp({
    databasePath,
    database,
    logger: !!options.logStream,
    logStream: options.logStream,
    printer: options.printer,
    backup: options.backup,
    webDist: options.webDist,
    restart: options.restart,
    reports: options.reports ?? { worker: false },
    // The seeded test branch has a catalog of its own, so the connect check is off unless a test turns it on (`catalogGate: true`).
    sync: { catalogGate: false, ...(options.sync ?? { enabled: false }) },
  });
  await app.ready();
  if (!options.blindCount) await app.database.run('UPDATE store_settings SET cashier_blind_count = 0 WHERE id = 1');
  // Listen once on a free port. Letting supertest start and stop the server per request breaks requests that are
  // built before an `await` (it closes the server under them).
  await app.listen({ host: '127.0.0.1', port: 0 });
  const http = request(app.server);
  const address = app.server.address();
  const url = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';

  return {
    http,
    seed,
    databasePath,
    db: app.database,
    url,
    app,
    routes: app.registeredRoutes,
    async login(role) {
      const u = seed.users[role];
      const res = await http.post('/api/v1/auth/login').send({ username: u.username, password: u.password });
      return res.body.accessToken as string;
    },
    async openRegister(token) {
      const res = await http
        .post('/api/v1/registers/open')
        .set('Authorization', `Bearer ${token}`)
        .send({
          terminalId: 'T1',
          openingBalances: [
            { method: 'cash', currency: 'USD', amount: 7000 },
            { method: 'cash', currency: 'LBP', amount: 3_000_000 },
          ],
        });
      return res.body;
    },
    newSaleBody(over = {}) {
      return {
        clientSaleId: randomUUID(),
        customerId: 1,
        items: [{ productId: seed.products.towel.id, qty: '1', unitPriceLbp: 75000 }],
        payments: [{ method: 'cash', currency: 'LBP', amount: 75000 }],
        ...over,
      };
    },
    async close() {
      await app.close();
      await dropDatabase();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Test seed contract (implemented in branch-server/src/db/seed-test.ts):
 *  customers: id 1 = Walk-In (no credit), id 2 = "Test Customer" (registered, balance 0)
 *  settings: lbpRounding = 5000 (stock never blocks sales, so there is no stock setting)
 *  products.towel   barcode 5287000107945  price 75,000 LBP   stock 10   stockAlert null (no alert)
 *  products.choc    barcode 9342390005250  price 50,000 LBP   stock 100
 *  products.usd     barcode 5711953005251  price $2.50 (currency USD, 250 cents)  stock 10
 *  products.rare    barcode 1111111111116  price 10,000 LBP   stock 1
 *  products.kg      barcode 2000000000008  price 400,000 LBP per KG (fractional unit) stock 5.000
 *  suppliers.main (id from seed), units.piece (non-fractional)
 */
