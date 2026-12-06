import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import type { Database } from '@pos/core/adapter';
import { connectDatabase } from '@pos/core/connect';
import type { ServerConfig } from '@pos/core/dbconfig';

// The throwaway database servers `npm run dev:databases` starts (scripts/dev-databases.mjs, docs/25 §3). A test that wants them asks here; an engine
// whose server is not running is reported as skipped, so a PC without them still runs everything else.
// (HQ's own copy of branch-server/tests/helpers/databases.ts: a project's tests never import another project's. It adds `existing`, to bring an HQ
// back on the same database after a stop.)
const here = dirname(fileURLToPath(import.meta.url));
const file = process.env.POS_TEST_DBS ?? resolve(here, '../../.dev-data/dbservers/servers.json');

export type TestServer = ServerConfig & { flavour: 'postgres' | 'mysql' | 'mariadb' };
export type TestEngine = 'sqlite' | TestServer['flavour'];

/** The engine the tests run on: SQLite unless `POS_TEST_ENGINE` is `postgres`, `mysql` or `mariadb`. */
export const TEST_ENGINE = (process.env.POS_TEST_ENGINE ?? 'sqlite') as TestEngine;

const reachable = (host: string, port: number) =>
  new Promise<boolean>((ok) => {
    const s = net.connect({ host, port }, () => (s.destroy(), ok(true)));
    s.on('error', () => ok(false));
    s.setTimeout(800, () => (s.destroy(), ok(false)));
  });

/** The test servers that answer right now, by flavour. */
export async function testServers(): Promise<Partial<Record<TestServer['flavour'], TestServer>>> {
  if (!existsSync(file)) return {};
  const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, TestServer>;
  const out: Partial<Record<TestServer['flavour'], TestServer>> = {};
  for (const [flavour, s] of Object.entries(all))
    if (await reachable(s.host, s.port)) out[flavour as TestServer['flavour']] = { ...s, flavour: flavour as TestServer['flavour'] };
  return out;
}

/**
 * A fresh, empty database on one engine, and the way to throw it away. SQLite: a temp file. A server engine: a new database made and dropped by the
 * test user. With `existing` (a database name a stopped test program used) it connects to that one instead of making a new one.
 */
export async function openTestDatabase(
  flavour: TestEngine,
  servers: Partial<Record<TestServer['flavour'], TestServer>>,
  existing?: string,
): Promise<{ db: Database; name: string; cleanup: () => Promise<void> }> {
  if (flavour === 'sqlite') {
    const folder = mkdtempSync(join(tmpdir(), 'pos-engine-'));
    const db = await connectDatabase({ engine: 'sqlite', file: join(folder, 'x.db') });
    return {
      db,
      name: join(folder, 'x.db'),
      cleanup: async () => {
        await db.close?.();
        rmSync(folder, { recursive: true, force: true });
      },
    };
  }
  const server = servers[flavour];
  if (!server) throw new Error(`the ${flavour} test server is not running`);
  const admin = await connectDatabase(server);
  const dbName = existing ?? `pos_t_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6)}`;
  if (!existing)
    await admin.run(
      server.engine === 'postgres' ? `CREATE DATABASE ${dbName}` : `CREATE DATABASE ${dbName} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
    );
  const db = await connectDatabase({ ...server, database: dbName });
  return {
    db,
    name: dbName,
    cleanup: async () => {
      await db.close?.();
      // Windows can still hold a file of a database an instant after its connections closed ("Directory not empty"): try again a few times
      for (let attempt = 1; ; attempt++) {
        try {
          await admin.run(`DROP DATABASE IF EXISTS ${dbName}`);
          break;
        } catch (err) {
          void err;
          if (attempt >= 5) break; // a test database left behind is harmless: `npm run dev:databases -- prune` drops them
          await new Promise((r) => setTimeout(r, 500 * attempt));
        }
      }
      await admin.close?.();
    },
  };
}
