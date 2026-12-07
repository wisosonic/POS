// Take a backup of the online shop now. Safe while the shop is running.
//   npm run backup -- [--to <folder>] [--copy <folder>] [--keep <n>]
// Folders default to BACKUP_DIR and BACKUP_COPY_DIR; the passphrase comes from BACKUP_PASSPHRASE (never the command line). Every engine gets the same
// kind of file: the shop's rows, written by the program itself (docs/25-database-engines.md §5).
import BetterSqlite from 'better-sqlite3';
import { resolve } from 'node:path';
import type { Database } from '@pos/core/adapter';
import { connectDatabase } from '@pos/core/connect';
import { createSqliteDatabase } from '@pos/core/sqlite';
import { createBackup } from '../backup/backup';
import { loadMarketConfig } from '../config';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const config = loadMarketConfig();
const dir = flag('to') ?? config.backupDir;
if (!dir) {
  process.stderr.write('Say where to put it: --to <folder>, or set BACKUP_DIR.\n');
  process.exit(2);
}
const keep = flag('keep') ? Number(flag('keep')) : config.backupKeep;
let close = async () => undefined as void;
try {
  let database: Database;
  if (config.db.engine === 'sqlite') {
    const handle = new BetterSqlite(resolve(config.databasePath), { readonly: true, fileMustExist: true }); // only the shop writes to its database
    close = async () => void handle.close();
    database = createSqliteDatabase(handle as never);
  } else {
    database = await connectDatabase(config.db);
    close = async () => database.close?.();
  }
  const r = await createBackup(database, {
    dir: resolve(dir),
    copyDir: flag('copy') ?? config.backupCopyDir,
    passphrase: config.backupPassphrase,
    keep,
  });
  process.stdout.write(
    `Backup written: ${r.path} (${(r.bytes / 1_048_576).toFixed(1)} MB${r.encrypted ? ', encrypted' : ', NOT encrypted'})\n`,
  );
  if (r.copiedTo) process.stdout.write(`Second copy: ${r.copiedTo}\n`);
  if (r.copyError) process.stderr.write(`WARNING: the second copy failed: ${r.copyError}\n`);
  if (r.pruned.length) process.stdout.write(`Removed ${r.pruned.length} old backup(s), keeping ${keep}.\n`);
  process.exitCode = r.copyError ? 1 : 0;
} catch (err) {
  process.stderr.write(`Backup FAILED: ${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await close();
}
