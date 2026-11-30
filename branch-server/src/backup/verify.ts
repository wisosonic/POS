import Database from 'better-sqlite3';
import { Worker } from 'node:worker_threads';
import { BackupError } from './errors';

/** Open a copy read-only and make sure it is a whole, consistent database of ours. Throws BackupError('INTEGRITY') otherwise. */
export function verifyDatabaseFile(path: string): void {
  let copy: InstanceType<typeof Database> | undefined;
  try {
    copy = new Database(path, { readonly: true, fileMustExist: true });
    const integrity = copy.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new BackupError('INTEGRITY', `The database copy failed its integrity check: ${String(integrity)}`);
    const broken = copy.pragma('foreign_key_check') as unknown[];
    if (broken.length > 0) throw new BackupError('INTEGRITY', `The database copy has ${broken.length} broken references`);
    const hasSchema = copy.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`).get();
    if (!hasSchema) throw new BackupError('NOT_A_BACKUP', 'This is not a Darwish POS database');
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError('NOT_A_BACKUP', `This file is not a readable database: ${(err as Error).message}`);
  } finally {
    copy?.close();
  }
}

export type OffThreadOptions = {
  /** Flags for the worker. By default it inherits the parent's, which is what lets it load TypeScript under `tsx`. */
  execArgv?: string[];
  /** Checking a copy that takes longer than this fails the backup (default 15 minutes). */
  timeoutMs?: number;
};

/**
 * The same check as `verifyDatabaseFile`, in a worker thread. SQLite is synchronous, so checking a big database (`integrity_check` reads every page)
 * holds the server's own thread for as long as it takes: on a 155 MB shop that was 0.7 s, during which no till could sell. The check only needs its
 * own read-only connection to the COPY, so it runs in a thread of its own and the till's thread stays free (docs/09 §7).
 *
 * If the worker itself cannot run (it could not load, it crashed), the copy is checked here instead: slower for the tills, but a backup never fails
 * or goes unchecked because of the worker. A real finding about the copy (damaged, not ours) is passed on exactly as the inline check would.
 */
export function verifyDatabaseFileOffThread(path: string, options: OffThreadOptions = {}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let worker: Worker | undefined;
    const done = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker?.terminate();
      finish();
    };
    const inline = () =>
      done(() => {
        try {
          verifyDatabaseFile(path);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    const timer = setTimeout(
      () => done(() => reject(new BackupError('INTEGRITY', 'Checking the backup copy took too long'))),
      options.timeoutMs ?? 15 * 60_000,
    );
    try {
      worker = new Worker(new URL('./verifyWorker.ts', import.meta.url), {
        workerData: { path },
        ...(options.execArgv ? { execArgv: options.execArgv } : {}),
      });
    } catch {
      inline();
      return;
    }
    worker.once('message', (m: { ok: true } | { ok: false; code: BackupError['code']; message: string }) =>
      done(() => (m.ok ? resolve() : reject(new BackupError(m.code, m.message)))),
    );
    worker.once('error', inline); // the worker could not do its job: check here
    worker.once('exit', () => {
      if (!settled) inline();
    });
  });
}
