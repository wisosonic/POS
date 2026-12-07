import { existsSync, mkdirSync, statSync } from 'node:fs';
import { copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '@pos/core/adapter';
import { openDumpFile, verifyDumpFile, writeDumpFile } from '@pos/core/dumpfile';
import { loadDump, userTables, wipeDatabase } from '@pos/core/logical';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import {
  BackupError,
  checkPassphrase,
  copyMissingPictures,
  prune,
  stamp,
  verifyBackupFile,
  type BackupOptions,
  type BackupResult,
} from './backup';

/**
 * A backup of a database on PostgreSQL or MySQL/MariaDB (docs/25-database-engines.md §5). The program writes the rows itself, through the adapter:
 * no `pg_dump` or `mysqldump` has to be installed on the machine, and the same file restores into ANY engine. It reads a snapshot of one moment
 * (the tills keep selling while it runs), checks the finished file by reading it back (every table's footer must add up), and optionally encrypts it
 * with the same passphrase and container the SQLite backups use. Retention, the second copy and the pictures work exactly as for a SQLite backup.
 */
export async function createLogicalBackup(database: Database, options: BackupOptions): Promise<BackupResult> {
  checkPassphrase(options.passphrase);
  const keep = Math.max(1, options.keep ?? 30);
  mkdirSync(options.dir, { recursive: true });

  const suffix = options.passphrase ? '.dump.gz.enc' : '.dump.gz';
  let base = `pos-${stamp(options.now ?? new Date())}`;
  for (let n = 1; existsSync(join(options.dir, `${base}${suffix}`)); n++) base = `pos-${stamp(options.now ?? new Date())}-${n}`;
  const file = `${base}${suffix}`;
  const path = join(options.dir, file);

  try {
    await writeDumpFile(database, path, { passphrase: options.passphrase, now: options.now });
    await verifyDumpFile(path, options.passphrase); // a backup is checked before it counts
  } catch (err) {
    await rm(path, { force: true }); // a failed backup leaves nothing that looks like one
    throw err;
  }

  const result: BackupResult = {
    file,
    path,
    bytes: statSync(path).size,
    encrypted: !!options.passphrase,
    pruned: await prune(options.dir, keep),
  };
  if (options.copyDir) {
    try {
      mkdirSync(options.copyDir, { recursive: true });
      const target = join(options.copyDir, file);
      await copyFile(path, target);
      result.copiedTo = target;
      await prune(options.copyDir, keep);
    } catch (err) {
      result.copyError = (err as Error).message;
    }
  }
  if (options.uploadsDir) {
    let copied = 0;
    try {
      copied = await copyMissingPictures(options.uploadsDir, join(options.dir, 'uploads'));
      if (options.copyDir) await copyMissingPictures(options.uploadsDir, join(options.copyDir, 'uploads'));
      result.pictures = { copied };
    } catch (err) {
      result.pictures = { copied, error: (err as Error).message };
    }
  }
  return result;
}

/**
 * Put a logical backup in place as the branch's database (the restore command; the server must be stopped). Everything that can be checked is checked BEFORE the
 * database is touched (the whole backup is read, every table's footer added up). A database that already has tables is replaced only with `force`,
 * and a copy of what was there is written first; if the load still fails, that copy is loaded instead, so the database is never left empty.
 */
export async function restoreLogicalBackup(
  database: Database,
  options: { from: string; passphrase?: string; migrationsDir: string; backupDir?: string; force?: boolean },
): Promise<{ safety?: string }> {
  await verifyBackupFile(options.from, options.passphrase);
  const hasTables = (await userTables(database, database.engine)).length > 0;
  if (hasTables && !options.force)
    throw new BackupError(
      'TARGET_EXISTS',
      'This database already has tables. Use --force to replace it (a copy of what is there now is written first).',
    );
  let safety: string | undefined;
  if (hasTables && options.backupDir)
    safety = (await createLogicalBackup(database, { dir: options.backupDir, passphrase: options.passphrase, keep: 1_000_000 })).path;
  const rebuild = async () => {
    await wipeDatabase(database);
    await migrateDatabase(database, migrationsDirFor(options.migrationsDir, database.engine));
  };
  const load = async (file: string) => {
    const opened = await openDumpFile(file, options.passphrase);
    try {
      await loadDump(database, opened.lines);
    } finally {
      await opened.close();
    }
  };
  await rebuild();
  try {
    await load(options.from);
  } catch (err) {
    if (safety) {
      await rebuild();
      await load(safety); // the data as it was
      throw new Error(`${(err as Error).message} The data as it was has been put back.`);
    }
    throw err;
  }
  return { safety };
}
