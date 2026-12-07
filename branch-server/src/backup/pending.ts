import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Database } from '@pos/core/adapter';
import { openDumpFile } from '@pos/core/dumpfile';
import { loadDump, wipeDatabase } from '@pos/core/logical';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { copyMissingPictures, restoreBackup, verifyBackupFile } from './backup';
import { createLogicalBackup } from './logicalBackup';

// A restore chosen on the Backups screen cannot happen under a running server (it owns the database file). The screen's request
// checks the backup, leaves this note beside the database and asks the server to stop; the launcher starts it again, and the
// start-up puts the backup in place before the database is opened.
export const pendingRestorePath = (databasePath: string) => `${databasePath}.restore-pending`;

export function requestRestore(databasePath: string, from: string): void {
  writeFileSync(pendingRestorePath(databasePath), JSON.stringify({ from }), 'utf8');
}

/** Apply a waiting restore, if there is one. Returns what happened in words, or null when nothing was waiting. Never throws. */
export async function applyPendingRestore(
  databasePath: string,
  passphrase: string | undefined,
  uploadsDir: string,
): Promise<string | null> {
  const note = pendingRestorePath(databasePath);
  if (!existsSync(note)) return null;
  try {
    const { from } = JSON.parse(readFileSync(note, 'utf8')) as { from: string };
    const r = await restoreBackup({ from, to: databasePath, passphrase, force: true });
    const pictures = await copyMissingPictures(join(dirname(from), 'uploads'), uploadsDir);
    return `restored ${from}; the old database is kept as ${r.previous}; ${pictures} pictures put back`;
  } catch (err) {
    return `restore FAILED, the existing database was not changed: ${(err as Error).message}`;
  } finally {
    await rm(note, { force: true });
  }
}

/**
 * The same for a database on PostgreSQL or MySQL/MariaDB (docs/25-database-engines.md §5): the backup is rows, so there is no file to put in place.
 * Everything that can be checked is checked BEFORE the database is touched (the whole backup is read and every table's footer added up), a copy
 * of what is there now is written next, then the tables are removed, built again by the migrations and loaded. If the load still fails, the copy
 * is loaded instead: the database is never left empty. The restored database forgets its identity towards HQ, as a restored SQLite file does.
 * Returns what happened in words, or null when nothing was waiting. Never throws.
 */
export async function applyPendingLogicalRestore(
  database: Database,
  options: {
    databasePath: string;
    passphrase: string | undefined;
    uploadsDir: string;
    /** Where backups are kept: the copy of what was there is written here. */
    backupDir: string | undefined;
    migrationsDir: string;
  },
): Promise<string | null> {
  const note = pendingRestorePath(options.databasePath);
  if (!existsSync(note)) return null;
  const rebuild = async () => {
    await wipeDatabase(database);
    await migrateDatabase(database, migrationsDirFor(options.migrationsDir, database.engine));
  };
  const loadFile = async (file: string) => {
    const opened = await openDumpFile(file, options.passphrase);
    try {
      await loadDump(database, opened.lines);
    } finally {
      await opened.close();
    }
  };
  try {
    const { from } = JSON.parse(readFileSync(note, 'utf8')) as { from: string };
    if (!/\.dump\.gz(\.enc)?$/.test(from))
      throw new Error('This backup is a SQLite file: it cannot be loaded into this database here (restore it with the restore command).');
    if (!options.backupDir) throw new Error('Backups are not set up: set BACKUP_DIR');
    await verifyBackupFile(from, options.passphrase);
    const safety = await createLogicalBackup(database, { dir: options.backupDir, passphrase: options.passphrase, keep: 1_000_000 });
    await rebuild();
    try {
      await loadFile(from);
    } catch (err) {
      await rebuild();
      await loadFile(safety.path); // the data as it was
      throw new Error(`${(err as Error).message} The data as it was has been put back.`);
    }
    // a restored database is not the one HQ knew: it forgets its identity (docs/24)
    await database.run('UPDATE sync_control SET instance_id = NULL WHERE id = 1').catch(() => undefined);
    const pictures = await copyMissingPictures(join(dirname(from), 'uploads'), options.uploadsDir);
    return `restored ${from}; the data as it was is kept as ${safety.file}; ${pictures} pictures put back`;
  } catch (err) {
    return `restore FAILED: ${(err as Error).message}`;
  } finally {
    await rm(note, { force: true });
  }
}
