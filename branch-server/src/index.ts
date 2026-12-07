import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildApp } from './app';
import { applyPendingLogicalRestore, applyPendingRestore } from './backup/pending';
import type { Database } from '@pos/core/adapter';
import { connectDatabase } from '@pos/core/connect';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { describeDb } from '@pos/core/dbconfig';
import { loadConfig } from './config';
import { MIGRATIONS_DIR, migrate } from './db/migrate';
import { seedReference, seedReferenceQ } from './db/seed';

/** The exit code that means "start me again" (a restore is waiting). scripts/dev.mjs knows it too. */
const RESTART_EXIT_CODE = 75;

// Server entry point: `npm run dev -w @pos/api` (watch) or `npm run start -w @pos/api`.
const config = loadConfig();
const databasePath = resolve(config.databasePath);
mkdirSync(dirname(databasePath), { recursive: true });

function refuse(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

let applied: string[];
let database: Database | undefined; // set for PostgreSQL and MySQL/MariaDB; SQLite is opened by buildApp from the file
if (config.db.engine === 'sqlite') {
  // A restore chosen on the Backups screen is applied here, before the database is opened (docs/07-operations.md).
  const restored = await applyPendingRestore(
    databasePath,
    config.backupPassphrase,
    resolve(config.uploadsDir ?? join(dirname(databasePath), 'uploads')),
  );
  if (restored) process.stdout.write(`${JSON.stringify({ level: 30, time: Date.now(), msg: `backup restore: ${restored}` })}\n`);

  // A copy of the database is made before an upgrade changes it (docs/07 §5), and a database made by a NEWER version is refused.
  try {
    applied = migrate(databasePath, { upgradeCopyDir: join(dirname(databasePath), 'pre-upgrade') });
  } catch (e) {
    if ((e as { code?: string }).code !== 'DATABASE_NEWER_THAN_SOFTWARE') throw e;
    refuse((e as Error).message);
  }
  seedReference(databasePath);
} else {
  // PostgreSQL or MySQL/MariaDB (docs/25-database-engines.md): the settings were checked in loadConfig; here the program connects and builds its tables.
  try {
    database = await connectDatabase(config.db);
    // A restore chosen on the Backups screen is applied here, before anything else touches the database (docs/25 §5).
    const restored = await applyPendingLogicalRestore(database, {
      databasePath,
      passphrase: config.backupPassphrase,
      uploadsDir: resolve(config.uploadsDir ?? join(dirname(databasePath), 'uploads')),
      backupDir: config.backupDir ? resolve(config.backupDir) : undefined,
      migrationsDir: MIGRATIONS_DIR,
    });
    if (restored)
      process.stdout.write(`${JSON.stringify({ level: 30, time: Date.now(), msg: `backup restore: ${restored}` })}\n`);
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
  await seedReferenceQ(database!);
}

// Outside production, with no BACKUP_DIR, backups go to a "backups" folder in the project (the folder holding apps/ and packages/).
const projectBackups = resolve(import.meta.dirname, '..', '..', '..', 'backups');
const app = await buildApp({
  databasePath,
  database,
  jwtSecret: config.jwtSecret,
  rateLimit: config.production,
  logger: true,
  backup: config.backupDir || config.production ? undefined : { dir: projectBackups },
  // A restore ends here: the server stops and the launcher (runner.bat, npm run dev, the Windows task) starts it again.
  restart: () => {
    app.log.info('stopping so the restored database can be put in place');
    void app.close().then(() => process.exit(RESTART_EXIT_CODE));
  },
});
app.log.info({ database: describeDb(config.db) }, 'database ready');
if (applied.length) app.log.info({ applied }, 'database migrated');

await app.listen({ host: config.host, port: config.port });
if (app.backups.configured) {
  app.backups.start();
  app.log.info(
    { at: config.backupAt, dir: app.backups.settings.dir, copyDir: config.backupCopyDir, encrypted: !!config.backupPassphrase },
    'daily backup on',
  );
} else app.log.warn('no backups: set BACKUP_DIR (see docs/07-operations.md)');

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close(); // closes the database so the WAL is checkpointed cleanly
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
