// Take a backup now, from the command line. Safe while HQ is running.
//   npm run backup --prefix cloud-hq -- [--to <folder>] [--copy <folder>] [--keep <n>]
// Folders default to BACKUP_DIR and BACKUP_COPY_DIR; the passphrase comes from BACKUP_PASSPHRASE (never from the command line,
// where other programs could read it). On SQLite it is SQLite's online copy (a file); on PostgreSQL or MySQL/MariaDB (DB_ENGINE) HQ writes the
// rows itself (docs/25-database-engines.md §5): no pg_dump or mysqldump is needed.
import Database from 'better-sqlite3';
import { dirname, join, resolve } from 'node:path';
import { connectDatabase } from '@pos/core/connect';
import { createBackup, type BackupResult } from '../backup/backup';
import { createLogicalBackup } from '../backup/logicalBackup';
import { loadCentralConfig } from '../config';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const config = loadCentralConfig();
const dir = flag('to') ?? config.backupDir;
if (!dir) {
  process.stderr.write('Say where to put it: --to <folder>, or set BACKUP_DIR.\n');
  process.exit(2);
}

const keep = flag('keep') ? Number(flag('keep')) : config.backupKeep;
const options = {
  dir: resolve(dir),
  copyDir: flag('copy') ?? config.backupCopyDir,
  passphrase: config.backupPassphrase,
  uploadsDir: config.uploadsDir ?? join(dirname(resolve(config.databasePath)), 'uploads'),
  keep,
};

let close = async () => undefined as void;
try {
  let r: BackupResult;
  if (config.db.engine === 'sqlite') {
    // Read-only: only the API process writes to the database.
    const db = new Database(resolve(config.databasePath), { readonly: true, fileMustExist: true });
    close = async () => void db.close();
    r = await createBackup(db, options);
  } else {
    const database = await connectDatabase(config.db);
    close = async () => database.close?.();
    r = await createLogicalBackup(database, options);
  }
  process.stdout.write(
    `Backup written: ${r.path} (${(r.bytes / 1_048_576).toFixed(1)} MB${r.encrypted ? ', encrypted' : ', NOT encrypted'})\n`,
  );
  if (r.copiedTo) process.stdout.write(`Second copy: ${r.copiedTo}\n`);
  if (r.pictures)
    process.stdout.write(
      `Pictures: ${r.pictures.copied} new ${r.pictures.copied === 1 ? 'picture' : 'pictures'} copied${r.pictures.error ? `, but with a problem: ${r.pictures.error}` : ''}\n`,
    );
  if (r.copyError) process.stderr.write(`WARNING: the second copy failed: ${r.copyError}\n`);
  if (r.pruned.length) process.stdout.write(`Removed ${r.pruned.length} old backup(s), keeping ${keep}.\n`);
  process.exitCode = r.copyError ? 1 : 0;
} catch (err) {
  process.stderr.write(`Backup FAILED: ${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await close();
}
