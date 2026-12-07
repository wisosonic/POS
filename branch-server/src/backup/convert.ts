import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { connectDatabase } from '@pos/core/connect';
import { openDumpFile, writeDumpFile } from '@pos/core/dumpfile';
import { loadDump } from '@pos/core/logical';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { BackupError, restoreBackup, stamp } from './backup';

// Moving a database between engines (docs/25-database-engines.md §5): a backup of one kind becomes the other kind. A SQLite backup file is opened as a
// database and written out as rows; rows are loaded into a new SQLite file. Both ways pass through the same logical dump, so what comes out is what
// went in (the per-table digests agree: tests/integration/backup-move.test.ts).

/** A SQLite backup file (`.db`, or `.db.enc` with the passphrase) as a plain logical dump file at `to` (`.dump.gz`). The SQLite file is only read. */
export async function sqliteBackupToDump(from: string, passphrase: string | undefined, to: string): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'pos-convert-'));
  try {
    const plain = join(work, 'backup.db');
    await restoreBackup({ from, to: plain, passphrase, force: true }); // decrypts, checks it is a database, and makes it a file of its own
    const db = await connectDatabase({ engine: 'sqlite', file: plain });
    try {
      await writeDumpFile(db, to);
    } finally {
      await db.close?.();
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * A logical dump file (`.dump.gz`, `.dump.gz.enc` with the passphrase) as a new SQLite database at `to`, built by the migrations and loaded. An existing
 * file is replaced only with `force`, and is kept beside the new one as `<name>.before-restore-<time>`. The new database forgets its identity towards HQ.
 */
export async function dumpToSqliteFile(
  from: string,
  passphrase: string | undefined,
  to: string,
  options: { force?: boolean; migrationsDir: string; now?: Date },
): Promise<{ to: string; previous?: string }> {
  if (existsSync(to) && !options.force)
    throw new BackupError('TARGET_EXISTS', `${to} already exists. Stop the service and use --force to replace it (the old one is kept)`);
  mkdirSync(dirname(to), { recursive: true });
  const temp = `${to}.restoring`;
  await rm(temp, { force: true });
  try {
    const db = await connectDatabase({ engine: 'sqlite', file: temp });
    try {
      await migrateDatabase(db, migrationsDirFor(options.migrationsDir, 'sqlite'));
      // sync: a SQLite transaction may not wait for the disk, so the file is unpacked first and read with plain reads
      const opened = await openDumpFile(from, passphrase, { sync: true });
      try {
        await loadDump(db, opened.lines);
      } finally {
        await opened.close();
      }
      await db.run('UPDATE sync_control SET instance_id = NULL WHERE id = 1'); // a database made this way is not the one HQ knew (docs/24)
    } finally {
      await db.close?.();
    }
  } catch (err) {
    for (const ext of ['', '-wal', '-shm']) await rm(temp + ext, { force: true });
    throw err;
  }
  let previous: string | undefined;
  if (existsSync(to)) {
    previous = `${to}.before-restore-${stamp(options.now ?? new Date())}`;
    await rename(to, previous);
    for (const ext of ['-wal', '-shm']) if (existsSync(to + ext)) await rename(to + ext, previous + ext);
  }
  for (const ext of ['-wal', '-shm']) await rm(to + ext, { force: true });
  await rename(temp, to);
  return { to, previous };
}
