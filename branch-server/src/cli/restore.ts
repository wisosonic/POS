// Put a backup in place as the live database. STOP THE SERVICE FIRST.
//   npm run restore --prefix branch-server -- --from <backup file> [--db <database file>] [--force]
// The backup is decrypted and checked before anything existing is touched. Without --force it refuses to replace a database.
// It reads BOTH kinds of backup, whichever engine the server is set to (DB_ENGINE), so this is also how a database MOVES between engines:
//   - a SQLite backup (`.db`, `.db.enc`) or a backup of rows (`.dump.gz`, `.dump.gz.enc`, made on PostgreSQL or MySQL/MariaDB);
//   - into a SQLite file (the old file is kept beside the new one as <name>.before-restore-<time>) or into the database named by DB_*
//     (the tables are rebuilt by the migrations and loaded; a copy of what was there goes to BACKUP_DIR first and is put back if the load fails).
// Take the backup with the old settings, change DB_* to the new engine, create an empty database there, then run this (docs/25 §5).
// The passphrase comes from BACKUP_PASSPHRASE.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { connectDatabase } from '@pos/core/connect';
import { BackupError, copyMissingPictures, isLogicalBackupName, restoreBackup } from '../backup/backup';
import { dumpToSqliteFile, sqliteBackupToDump } from '../backup/convert';
import { restoreLogicalBackup } from '../backup/logicalBackup';
import { loadConfig } from '../config';
import { MIGRATIONS_DIR } from '../db/migrate';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const config = loadConfig();
const from = flag('from');
if (!from) {
  process.stderr.write('Say which backup: --from <backup file>\n');
  process.exit(2);
}

try {
  const source = resolve(from);
  const force = args.includes('--force');
  const logical = isLogicalBackupName(source);
  let target: string;
  if (config.db.engine === 'sqlite') {
    const to = resolve(flag('db') ?? config.databasePath);
    if (!logical) {
      const r = await restoreBackup({ from: source, to, passphrase: config.backupPassphrase, force });
      target = r.to;
      process.stdout.write(`Restored into ${r.to}\n`);
      if (r.previous) process.stdout.write(`The database that was there is kept as ${r.previous}\n`);
    } else {
      const r = await dumpToSqliteFile(source, config.backupPassphrase, to, { force, migrationsDir: MIGRATIONS_DIR });
      target = r.to;
      process.stdout.write(`Rows loaded into a new SQLite database: ${r.to}\n`);
      if (r.previous) process.stdout.write(`The database that was there is kept as ${r.previous}\n`);
    }
  } else {
    const work = await mkdtemp(join(tmpdir(), 'pos-restore-'));
    const database = await connectDatabase(config.db);
    try {
      let rows = source;
      if (!logical) {
        // a SQLite backup into another engine: read it as a database and write it out as rows first
        rows = join(work, 'converted.dump.gz');
        await sqliteBackupToDump(source, config.backupPassphrase, rows);
      }
      const r = await restoreLogicalBackup(database, {
        from: rows,
        passphrase: logical ? config.backupPassphrase : undefined, // the converted file is plain
        migrationsDir: MIGRATIONS_DIR,
        backupDir: config.backupDir ? resolve(config.backupDir) : undefined,
        force,
      });
      target = resolve(config.databasePath);
      process.stdout.write('Restored into the database named by DB_NAME.\n');
      if (r.safety) process.stdout.write(`What was there is kept as ${r.safety}\n`);
    } finally {
      await database.close?.();
      await rm(work, { recursive: true, force: true });
    }
  }
  // The pictures live in an "uploads" folder beside the backups: put back the ones this PC does not have.
  const pictures = await copyMissingPictures(join(dirname(source), 'uploads'), config.uploadsDir ?? join(dirname(target), 'uploads'));
  process.stdout.write(`Pictures: ${pictures} ${pictures === 1 ? 'picture' : 'pictures'} put back.\n`);
  process.stdout.write('Start the service again. Check a recent sale before opening the shop.\n');
} catch (err) {
  process.stderr.write(`Restore FAILED, nothing was changed: ${(err as Error).message}\n`);
  process.exitCode = err instanceof BackupError ? 1 : 3;
}
