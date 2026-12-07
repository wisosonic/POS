// Put a backup in place as the shop's database. STOP THE SHOP FIRST.
//   npm run restore -- --from <backup file> [--force]
// The database is the one the settings name (DATABASE_PATH, or DB_ENGINE and the DB_* settings), so this is also how a shop moves to another engine:
// point the settings at an empty database on the new engine and restore. The whole backup is checked before anything is touched. A SQLite file that
// exists is replaced only with --force and kept beside the new one; on another engine a database that has tables is replaced only with --force, a
// copy of it is written to BACKUP_DIR first and put back if the load fails. The passphrase comes from BACKUP_PASSPHRASE.
import { resolve } from 'node:path';
import { connectDatabase } from '@pos/core/connect';
import { BackupError, restoreBackup, restoreIntoSqliteFile } from '../backup/backup';
import { loadMarketConfig } from '../config';
import { MIGRATIONS_DIR } from '../db/migrate';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const config = loadMarketConfig();
const from = flag('from');
if (!from) {
  process.stderr.write('Say which backup: --from <backup file>\n');
  process.exit(2);
}
try {
  const common = {
    from: resolve(from),
    passphrase: config.backupPassphrase,
    migrationsDir: MIGRATIONS_DIR,
    force: args.includes('--force'),
  };
  if (config.db.engine === 'sqlite') {
    const r = await restoreIntoSqliteFile(resolve(config.databasePath), common);
    process.stdout.write(`Restored into ${resolve(config.databasePath)}\n`);
    if (r.previous) process.stdout.write(`The database that was there is kept as ${r.previous}\n`);
  } else {
    const database = await connectDatabase(config.db);
    try {
      const r = await restoreBackup(database, { ...common, backupDir: config.backupDir ? resolve(config.backupDir) : undefined });
      process.stdout.write('Restored into the database named by DB_NAME.\n');
      if (r.safety) process.stdout.write(`What was there is kept as ${r.safety}\n`);
    } finally {
      await database.close?.();
    }
  }
  process.stdout.write('Start the shop again. It pulls the catalog from HQ within a minute.\n');
} catch (err) {
  process.stderr.write(`Restore FAILED: ${(err as Error).message}\n`);
  process.exitCode = err instanceof BackupError ? 1 : 3;
}
