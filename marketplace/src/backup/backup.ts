import { existsSync, mkdirSync, statSync } from 'node:fs';
import { copyFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { connectDatabase } from '@pos/core/connect';
import type { Database } from '@pos/core/adapter';
import { DUMP_FILE, openDumpFile, verifyDumpFile, writeDumpFile } from '@pos/core/dumpfile';
import { loadDump, userTables, wipeDatabase } from '@pos/core/logical';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';

// The online shop's backup (docs/25-database-engines.md §5, docs/22). One kind of file for every engine: the shop's tables as rows, gzipped and, with a
// passphrase, encrypted in the container the other programs use (`shop-YYYYMMDD-HHMMSS.dump.gz[.enc]`). The program writes it itself, through the
// adapter, from a snapshot of one moment (customers keep ordering while it runs), and reads it back before it counts. Nothing else has to be installed.
// What it holds is the shop's own data: customer accounts, addresses and sessions. The catalog copy is rebuilt from HQ within a minute of a restore.

export class BackupError extends Error {
  constructor(
    readonly code: 'NOT_CONFIGURED' | 'PASSPHRASE_REQUIRED' | 'TARGET_EXISTS' | 'NOT_A_BACKUP',
    message: string,
  ) {
    super(message);
  }
}

export const MIN_PASSPHRASE = 12;
const NAME = /^shop-\d{8}-\d{6}(-\d+)?\.dump\.gz(\.enc)?$/;

export type BackupOptions = { dir: string; copyDir?: string; passphrase?: string; keep?: number; now?: Date };
export type BackupResult = {
  file: string;
  path: string;
  bytes: number;
  encrypted: boolean;
  pruned: string[];
  copiedTo?: string;
  copyError?: string;
};
export type BackupFile = { file: string; bytes: number; modifiedAt: string; encrypted: boolean };

export const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export function checkPassphrase(passphrase: string | undefined): void {
  if (passphrase !== undefined && passphrase.length < MIN_PASSPHRASE)
    throw new BackupError('PASSPHRASE_REQUIRED', `The backup passphrase must be at least ${MIN_PASSPHRASE} characters`);
}

// Newest first. Two in the same second differ by a "-n" before the extension; the number is compared as a number so the later one is the one kept.
const order = (file: string) =>
  file.replace(/^shop-(\d{8}-\d{6})(?:-(\d+))?.*$/, (_m, t: string, n?: string) => `${t}-${String(n ?? 0).padStart(6, '0')}`);

export async function listBackups(dir: string): Promise<BackupFile[]> {
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((n) => NAME.test(n)).sort((a, b) => order(b).localeCompare(order(a)));
  return Promise.all(
    names.map(async (file) => {
      const s = await stat(join(dir, file));
      return { file, bytes: s.size, modifiedAt: s.mtime.toISOString(), encrypted: file.endsWith('.enc') };
    }),
  );
}

export async function prune(dir: string, keep: number): Promise<string[]> {
  const old = (await listBackups(dir)).slice(keep).map((b) => b.file);
  for (const file of old) await rm(join(dir, file), { force: true });
  return old;
}

/** Take a backup now. A failed one leaves nothing that looks like a backup, and a failed second copy never fails the backup. */
export async function createBackup(database: Database, options: BackupOptions): Promise<BackupResult> {
  checkPassphrase(options.passphrase);
  const keep = Math.max(1, options.keep ?? 30);
  mkdirSync(options.dir, { recursive: true });
  const suffix = options.passphrase ? '.dump.gz.enc' : '.dump.gz';
  const time = stamp(options.now ?? new Date());
  let base = `shop-${time}`;
  for (let n = 1; existsSync(join(options.dir, `${base}${suffix}`)); n++) base = `shop-${time}-${n}`;
  const file = `${base}${suffix}`;
  const path = join(options.dir, file);
  try {
    await writeDumpFile(database, path, { passphrase: options.passphrase, now: options.now });
    await verifyDumpFile(path, options.passphrase); // a backup is checked before it counts
  } catch (err) {
    await rm(path, { force: true });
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
  return result;
}

/**
 * Put a backup in place as the shop's database (the restore command; the shop must be stopped). The whole backup is read and checked BEFORE the
 * database is touched. A database that already has tables is replaced only with `force`; a copy of what was there is written first and loaded again
 * if the load fails, so the database is never left empty. The same file restores into any engine (it is also how a shop moves between engines).
 */
export async function restoreBackup(
  database: Database,
  options: { from: string; passphrase?: string; migrationsDir: string; backupDir?: string; force?: boolean },
): Promise<{ safety?: string }> {
  if (!NAME.test(options.from.split(/[\\/]/).pop() ?? ''))
    throw new BackupError('NOT_A_BACKUP', 'This is not a backup of the online shop (shop-….dump.gz)');
  await verifyDumpFile(options.from, options.passphrase);
  const hasTables = (await userTables(database, database.engine)).length > 0;
  if (hasTables && database.engine === 'sqlite')
    throw new BackupError(
      'TARGET_EXISTS',
      'A SQLite database is replaced as a file: use restoreIntoSqliteFile (the restore command does).',
    );
  if (hasTables && !options.force)
    throw new BackupError(
      'TARGET_EXISTS',
      'This database already has tables. Use --force to replace it (a copy of what is there now is written first).',
    );
  let safety: string | undefined;
  if (hasTables && options.backupDir)
    safety = (await createBackup(database, { dir: options.backupDir, passphrase: options.passphrase, keep: 1_000_000 })).path;
  const rebuild = async (wipe: boolean) => {
    if (wipe) await wipeDatabase(database); // an empty database (always the case on SQLite, which is replaced as a file) needs only its tables
    await migrateDatabase(database, migrationsDirFor(options.migrationsDir, database.engine));
  };
  const load = async (file: string) => {
    // a SQLite transaction may not wait for the disk: its file is unpacked first and read with plain reads
    const opened = await openDumpFile(file, options.passphrase, { sync: database.engine === 'sqlite' });
    try {
      await loadDump(database, opened.lines);
    } finally {
      await opened.close();
    }
  };
  await rebuild(hasTables);
  try {
    await load(options.from);
  } catch (err) {
    if (safety) {
      await rebuild(true);
      await load(safety);
      throw new Error(`${(err as Error).message} The data as it was has been put back.`);
    }
    throw err;
  }
  return { safety };
}

/**
 * Restore into a SQLite FILE (a SQLite database is replaced by a new file, not emptied). An existing file is replaced only with `force`, and is kept
 * beside the new one as `<name>.before-restore-<time>`; if the restore fails the old file is put back.
 */
export async function restoreIntoSqliteFile(
  file: string,
  options: { from: string; passphrase?: string; migrationsDir: string; force?: boolean; now?: Date },
): Promise<{ previous?: string }> {
  mkdirSync(dirname(file), { recursive: true });
  let previous: string | undefined;
  if (existsSync(file)) {
    if (!options.force)
      throw new BackupError('TARGET_EXISTS', `${file} already exists. Stop the shop and use --force to replace it (the old one is kept).`);
    await verifyDumpFile(options.from, options.passphrase); // checked BEFORE the old file is moved
    previous = `${file}.before-restore-${stamp(options.now ?? new Date())}`;
    for (const ext of ['', '-wal', '-shm']) if (existsSync(file + ext)) await rename(file + ext, previous + ext);
  }
  const database = await connectDatabase({ engine: 'sqlite', file });
  try {
    await restoreBackup(database, options);
  } catch (err) {
    await database.close?.();
    if (previous) {
      for (const ext of ['', '-wal', '-shm']) await rm(file + ext, { force: true });
      for (const ext of ['', '-wal', '-shm']) if (existsSync(previous + ext)) await rename(previous + ext, file + ext);
    } else for (const ext of ['', '-wal', '-shm']) await rm(file + ext, { force: true });
    throw err;
  }
  await database.close?.();
  return { previous };
}

export { DUMP_FILE };
