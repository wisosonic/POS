import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildMarket } from './app';
import { loadMarketConfig } from './config';
import type { Database } from '@pos/core/adapter';
import { connectDatabase } from '@pos/core/connect';
import { describeDb } from '@pos/core/dbconfig';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { MIGRATIONS_DIR, migrateMarket } from './db/migrate';
import { enrolWithCode } from './link';

// The online shop's entry point: `npm run start`. See docs/22-marketplace.md.
const config = loadMarketConfig();
const builtScreen = fileURLToPath(new URL('../web/dist', import.meta.url));
const databasePath = resolve(config.databasePath);
mkdirSync(dirname(databasePath), { recursive: true });
function refuse(message: string): never {
  process.stderr.write(`${message}
`);
  process.exit(1);
}

let applied: string[];
let database: Database | undefined; // set for PostgreSQL and MySQL/MariaDB; SQLite is opened by buildMarket from the file
if (config.db.engine === 'sqlite') {
  try {
    applied = migrateMarket(databasePath, { upgradeCopyDir: join(dirname(databasePath), 'pre-upgrade') });
  } catch (e) {
    if ((e as { code?: string }).code !== 'DATABASE_NEWER_THAN_SOFTWARE') throw e;
    refuse((e as Error).message);
  }
} else {
  // PostgreSQL or MySQL/MariaDB (docs/25-database-engines.md): the settings were checked in loadMarketConfig; here the shop connects and builds its tables.
  try {
    database = await connectDatabase(config.db);
    applied = await migrateDatabase(database, migrationsDirFor(MIGRATIONS_DIR, database.engine));
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (
      code !== 'DB_CONNECT_FAILED' &&
      code !== 'DATABASE_NEWER_THAN_SOFTWARE' &&
      !/no (postgres|mysql) migrations/.test((e as Error).message)
    )
      throw e;
    await database?.close?.();
    refuse((e as Error).message); // names the host and why, never the password
  }
}

const app = await buildMarket({
  databasePath,
  database,
  hqUrl: config.hqUrl,
  hqToken: config.hqToken,
  allowedHosts: config.allowedHosts,
  production: config.production,
  webDist: config.webDist ?? (existsSync(builtScreen) ? builtScreen : undefined),
  picturesDir: config.picturesDir,
  pullSeconds: config.pullSeconds,
  trustProxy: config.trustProxy,
  powBits: config.powBits,
  backup: {
    dir: config.backupDir ? resolve(config.backupDir) : undefined,
    copyDir: config.backupCopyDir ? resolve(config.backupCopyDir) : undefined,
    passphrase: config.backupPassphrase,
    at: config.backupAt,
    keep: config.backupKeep,
  },
  logger: true,
});
app.log.info({ database: describeDb(config.db) }, 'online shop database ready');
if (applied.length) app.log.info({ migrations: applied }, 'online shop database migrated');
// A one-time code in the settings is traded for the token once, when there is no token yet.
if (config.hqCode && !(await app.hq.isLinked())) {
  const r = await enrolWithCode(app.hq, config.hqCode);
  app.log.info({ linked: r.ok }, r.ok ? 'linked to HQ' : `could not link to HQ: ${r.error}`);
}

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await app.listen({ host: config.host, port: config.port });
