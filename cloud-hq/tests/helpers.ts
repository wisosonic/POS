import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import request from 'supertest';
import type { Database } from '@pos/core/adapter';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { buildCentral } from '../src/app';
import { MIGRATIONS_DIR, migrateCentral } from '../src/db/migrate';
import { TEST_ENGINE, openTestDatabase, testServers } from './databases';

export { TEST_ENGINE };

/** The interim HQ admin credential used by the tests. */
export const ADMIN_TOKEN = 'test-hq-admin-token-0123456789abcdef';
export const adminAuth = { Authorization: `Bearer ${ADMIN_TOKEN}` };
export const branchAuth = (token: string) => ({ 'X-Branch-Token': token });

export type Hq = {
  app: FastifyInstance;
  /** http://127.0.0.1:<port> */
  url: string;
  port: number;
  /** The SQLite file. On another engine it is a name (`postgres:pos_t_...`) that `startHq({ databasePath })` turns back into the same database; use `db` to look inside. */
  databasePath: string;
  /** HQ's database through the adapter: how a test looks inside on EVERY engine (`await hq.db.one(sql, [params])`). */
  db: Database;
  http: ReturnType<typeof request>;
  /** Stop listening and close the database (the data stays, so `startHq({ databasePath, port })` brings the same HQ back). */
  stop: () => Promise<void>;
  /** Stop and delete everything. */
  close: () => Promise<void>;
};

/**
 * A real HQ server on a free port with its own throwaway database file, for a test. Pass `databasePath` and `port` of a stopped one
 * to bring the same HQ back (an outage and a recovery).
 */
export async function startHq(
  options: {
    databasePath?: string;
    port?: number;
    rateLimit?: boolean;
    allowedHosts?: string[];
    backup?: { dir?: string; copyDir?: string; passphrase?: string; keep?: number };
    webDist?: string;
    alerts?: import('../src/modules/alerts/service').AlertsOptions;
    /** Online orders one customer may have live at once. The tests place many orders for one customer, so it is high unless a test is about the limit. */
    maxOpenOrders?: number;
    /** Called when HQ asks to be restarted (the database chosen on the first-run page). */
    restart?: () => void;
  } = {},
): Promise<Hq> {
  // SQLite (the default): a file of its own. Another engine (POS_TEST_ENGINE): a database of its own on the throwaway server, brought back by name.
  const onServer = TEST_ENGINE !== 'sqlite';
  const dir = options.databasePath && !onServer ? undefined : mkdtempSync(join(tmpdir(), 'pos-hq-'));
  let database: Database | undefined;
  let dropDatabase: () => Promise<void> = async () => undefined;
  let databasePath: string;
  if (onServer) {
    const prefix = `${TEST_ENGINE}:`;
    const existing = options.databasePath?.startsWith(prefix) ? options.databasePath.slice(prefix.length) : undefined;
    const opened = await openTestDatabase(TEST_ENGINE, await testServers(), existing);
    database = opened.db;
    dropDatabase = opened.cleanup;
    if (!existing) await migrateDatabase(database, migrationsDirFor(MIGRATIONS_DIR, database.engine));
    databasePath = `${prefix}${opened.name}`;
  } else {
    databasePath = options.databasePath ?? join(dir!, 'hq.db');
    migrateCentral(databasePath);
  }
  const app = await buildCentral({
    databasePath: onServer ? join(dir!, 'hq.db') : databasePath,
    database,
    uploadsDir: onServer ? join(dir!, 'uploads') : undefined,
    adminToken: ADMIN_TOKEN,
    rateLimit: options.rateLimit,
    allowedHosts: options.allowedHosts,
    webDist: options.webDist,
    restart: options.restart,
    maxOpenOrders: options.maxOpenOrders ?? 1000,
    alerts: { schedule: false, ...options.alerts },
    backup: options.backup ? { at: '02:00', keep: 30, schedule: false, ...options.backup } : undefined,
  });
  await app.ready();
  await app.listen({ host: '127.0.0.1', port: options.port ?? 0 });
  const address = app.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await app.close();
  };
  return {
    app,
    url: `http://127.0.0.1:${port}`,
    port,
    databasePath,
    db: app.database,
    http: request(app.server),
    stop,
    async close() {
      await stop();
      await dropDatabase();
      if (dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}
