// Put a backup in place as the live database. STOP THE SERVICE FIRST.
//   npm run restore --prefix cloud-hq -- --from <backup file> [--db <database file>] [--force]
// The backup is decrypted and checked before anything existing is touched. Without --force it refuses to replace a database.
// On SQLite the old database file is kept beside the new one as <name>.before-restore-<time>. On PostgreSQL or MySQL/MariaDB (DB_ENGINE) the backup
// is rows (a `.dump.gz` file): the tables are rebuilt by the migrations and loaded, and a copy of what was there is written to BACKUP_DIR first and
// put back if the load fails (docs/25-database-engines.md §5). The passphrase comes from BACKUP_PASSPHRASE.
import { dirname, join, resolve } from 'node:path';
import { connectDatabase } from '@pos/core/connect';
import { BackupError, copyMissingPictures, isLogicalBackupName, restoreBackup } from '../backup/backup';
import { restoreLogicalBackup } from '../backup/logicalBackup';
import { loadCentralConfig } from '../config';
import { MIGRATIONS_DIR } from '../db/migrate';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const config = loadCentralConfig();
const from = flag('from');
if (!from) {
  process.stderr.write('Say which backup: --from <backup file>\n');
  process.exit(2);
}

try {
  const source = resolve(from);
  const serverEngine = config.db.engine !== 'sqlite';
  if (serverEngine !== isLogicalBackupName(source))
    throw new BackupError(
      'NOT_A_BACKUP',
      serverEngine
        ? 'This backup is a SQLite file, and HQ is set to PostgreSQL or MySQL/MariaDB: only a .dump.gz backup (rows) can be loaded here.'
        : 'This backup holds rows (.dump.gz), and HQ is set to SQLite: restore it with DB_ENGINE set to the engine it came from, or take a SQLite backup.',
    );
  let target: string;
  if (!serverEngine) {
    const r = await restoreBackup({
      from: source,
      to: resolve(flag('db') ?? config.databasePath),
      passphrase: config.backupPassphrase,
      force: args.includes('--force'),
    });
    target = r.to;
    process.stdout.write(`Restored into ${r.to}\n`);
    if (r.previous) process.stdout.write(`The database that was there is kept as ${r.previous}\n`);
  } else {
    const database = await connectDatabase(config.db);
    try {
      const r = await restoreLogicalBackup(database, {
        from: source,
        passphrase: config.backupPassphrase,
        migrationsDir: MIGRATIONS_DIR,
        backupDir: config.backupDir ? resolve(config.backupDir) : undefined,
        force: args.includes('--force'),
      });
      target = resolve(config.databasePath);
      process.stdout.write('Restored into the database named by DB_NAME.\n');
      if (r.safety) process.stdout.write(`What was there is kept as ${r.safety}\n`);
    } finally {
      await database.close?.();
    }
  }
  // The pictures live in an "uploads" folder beside the backups: put back the ones this PC does not have.
  const pictures = await copyMissingPictures(join(dirname(source), 'uploads'), config.uploadsDir ?? join(dirname(target), 'uploads'));
  process.stdout.write(`Pictures: ${pictures} ${pictures === 1 ? 'picture' : 'pictures'} put back.\n`);
  process.stdout.write('Start HQ again. Check that every branch reconnects (GET /monitoring/branches).\n');
} catch (err) {
  process.stderr.write(`Restore FAILED, nothing was changed: ${(err as Error).message}\n`);
  process.exitCode = err instanceof BackupError ? 1 : 3;
}
