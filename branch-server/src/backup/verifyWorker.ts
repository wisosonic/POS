import { parentPort, workerData } from 'node:worker_threads';
import { BackupError } from './errors';
import { verifyDatabaseFile } from './verify';

// The checking worker (verify.ts): checks one backup copy on its own read-only connection, answers once, and ends. It never writes.
const port = parentPort!;
try {
  verifyDatabaseFile((workerData as { path: string }).path);
  port.postMessage({ ok: true });
} catch (e) {
  if (e instanceof BackupError) port.postMessage({ ok: false, code: e.code, message: e.message });
  else port.postMessage({ ok: false, code: 'NOT_A_BACKUP', message: e instanceof Error ? e.message : String(e) });
}
