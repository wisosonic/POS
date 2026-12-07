import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildCentral } from './app';
import { loadCentralConfig } from './config';
import { MIGRATIONS_DIR, migrateCentral } from './db/migrate';
import type { Database } from '@pos/core/adapter';
import { connectDatabase } from '@pos/core/connect';
import { describeDb } from '@pos/core/dbconfig';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';

// The HQ server entry point: `npm run dev -w @pos/central` (watch) or `npm run start -w @pos/central`.
// HQ staff sign in with their own accounts (`npm run create-admin`); HQ_ADMIN_TOKEN is an optional break-glass credential. See docs/12-sync-and-hq.md.
// Settings may also live in a file named hq.env beside the database (KEY=value lines), or in HQ_ENV_FILE. A setting already in the environment wins.
// This lets a host whose launcher cannot be changed (a supervisor that only restarts the program) still be configured. Nothing is printed from it.
const envFile =
  process.env.HQ_ENV_FILE ?? (process.env.DATABASE_PATH ? join(dirname(resolve(process.env.DATABASE_PATH)), 'hq.env') : undefined);
if (envFile && existsSync(envFile)) process.loadEnvFile(envFile);
const config = loadCentralConfig();
// The HQ screen is built into cloud-hq/web/dist; HQ serves it from there unless WEB_DIST says otherwise.
const builtScreen = fileURLToPath(new URL('../web/dist', import.meta.url));
const defaultWebDist = () => (existsSync(builtScreen) ? builtScreen : undefined);
const databasePath = resolve(config.databasePath);
mkdirSync(dirname(databasePath), { recursive: true });
const RESTART_EXIT_CODE = 75;
function refuse(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

let applied: string[];
let database: Database | undefined; // set for PostgreSQL and MySQL/MariaDB; SQLite is opened by buildCentral from the file
if (config.db.engine === 'sqlite') {
  // A copy of the database is made before an upgrade changes it (docs/07 §5), and a database made by a NEWER version is refused.
  try {
    applied = migrateCentral(databasePath, { upgradeCopyDir: join(dirname(databasePath), 'pre-upgrade') });
  } catch (e) {
    if ((e as { code?: string }).code !== 'DATABASE_NEWER_THAN_SOFTWARE') throw e;
    refuse((e as Error).message);
  }
} else {
  // PostgreSQL or MySQL/MariaDB (docs/25-database-engines.md): the settings were checked in loadCentralConfig; here HQ connects and builds its tables.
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

const app = await buildCentral({
  databasePath,
  database,
  adminToken: config.adminToken,
  allowedHosts: config.allowedHosts,
  production: config.production,
  trustProxy: config.trustProxy,
  maxOpenOrders: config.maxOpenOrders,
  uploadsDir: config.uploadsDir ? resolve(config.uploadsDir) : undefined,
  webDist: config.webDist ?? defaultWebDist(),
  backup: {
    dir: config.backupDir ? resolve(config.backupDir) : undefined,
    copyDir: config.backupCopyDir ? resolve(config.backupCopyDir) : undefined,
    passphrase: config.backupPassphrase,
    at: config.backupAt,
    keep: config.backupKeep,
  },
  alerts: { webhookUrl: config.alertWebhookUrl, format: config.alertFormat },
  // The database was chosen on the first-run page: stop, and the launcher (run.bat, npm run dev, the Windows task) starts HQ again on it.
  restart: () => {
    app.log.info('stopping so HQ can start again on the chosen database');
    void app.close().then(() => process.exit(RESTART_EXIT_CODE));
  },
  logger: true,
});
app.log.info({ database: describeDb(config.db) }, 'HQ database ready');
if (applied.length) app.log.info({ migrations: applied }, 'HQ database migrated');

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await app.listen({ host: config.host, port: config.port });
