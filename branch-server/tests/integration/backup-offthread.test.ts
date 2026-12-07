import Database from 'better-sqlite3';
import { createDecipheriv, scryptSync } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BackupError, createBackup, restoreBackup, verifyDatabaseFile } from '../../src/backup/backup';
import { verifyDatabaseFileOffThread } from '../../src/backup/verify';
import { migrate } from '../../src/db/migrate';
import { openDatabase, type Db } from '../../src/db/open';
import { startCtx, TEST_ENGINE } from '../helpers/app';

// A SQLite database file, its online backup and a worker thread on that file: SQLite-only (backups of other engines are not made yet, docs/25).
const sqliteOnly = TEST_ENGINE !== 'sqlite';

// A backup's copy is checked in a thread of its own (docs/09 §7): checking a big database held the till's thread for a second or more, during which no
// sale could be made. These tests prove the check really leaves the thread free, says the same things as the inline check, falls back safely, and
// that the encryption (whose key derivation is now asynchronous) still follows the documented format.
const TSX = ['--import', 'tsx'];
const PASS = 'correct horse battery staple';
let dir: string;
let big: string; // a database large enough that checking it takes a noticeable time
let small: string;
let live: Db;

beforeAll(() => {
  if (sqliteOnly) return;
  dir = mkdtempSync(join(tmpdir(), 'pos-bk-thread-'));
  small = join(dir, 'small.db');
  migrate(small);
  big = join(dir, 'big.db');
  copyFileSync(small, big);
  const d = new Database(big);
  d.exec('CREATE TABLE filler (id INTEGER PRIMARY KEY, a TEXT NOT NULL, b INTEGER NOT NULL)');
  d.exec('CREATE INDEX ix_filler_a ON filler (a)');
  d.exec('CREATE INDEX ix_filler_b ON filler (b)');
  d.transaction(() => {
    const ins = d.prepare('INSERT INTO filler (a, b) VALUES (?, ?)');
    for (let i = 0; i < 300_000; i++) ins.run(`row-${i}-${'x'.repeat(40)}-${(i * 7919) % 100003}`, (i * 104729) % 1000003);
  })();
  d.pragma('journal_mode = DELETE');
  d.close();
  live = openDatabase(small);
}, 120_000);
afterAll(() => {
  if (sqliteOnly) return;
  live.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** Runs `work` while a timer fires every 5 ms, and says how long the thread was held at the worst moment. */
async function longestBlock(work: () => Promise<unknown> | unknown): Promise<number> {
  let worst = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - 5);
    last = now;
  }, 5);
  await new Promise((r) => setTimeout(r, 20));
  last = performance.now();
  await work();
  await new Promise((r) => setTimeout(r, 20)); // a block inside a synchronous step is only reported by the next tick
  clearInterval(timer);
  return worst;
}

describe.skipIf(sqliteOnly)('US-30: the backup copy is checked off the till’s thread', () => {
  it('the same check, in a worker, leaves the thread free (and the test would fail if it ran on the thread)', async () => {
    const inline = await longestBlock(() => verifyDatabaseFile(big));
    expect(inline, 'the test database must take a noticeable time to check, or this proves nothing').toBeGreaterThan(150);
    let offThread = Infinity; // best of three: a busy machine only makes a hold longer (see the createBackup test below)
    for (let i = 0; i < 3 && offThread >= inline / 3; i++)
      offThread = Math.min(offThread, await longestBlock(() => verifyDatabaseFileOffThread(big, { execArgv: TSX })));
    expect(offThread).toBeLessThan(inline / 3);
  }, 60_000);

  it('says the same things as the inline check: fine, damaged, not a database, missing', async () => {
    await expect(verifyDatabaseFileOffThread(small, { execArgv: TSX })).resolves.toBeUndefined();

    const damaged = join(dir, 'damaged.db');
    copyFileSync(big, damaged);
    const bytes = readFileSync(damaged);
    for (let i = 3 * 4096; i < 3 * 4096 + 4096; i++) bytes[i] = 0xff; // overwrite a whole page in the middle
    writeFileSync(damaged, bytes);
    const inlineError = await Promise.resolve()
      .then(() => verifyDatabaseFile(damaged))
      .catch((e: unknown) => e);
    const threadError = await verifyDatabaseFileOffThread(damaged, { execArgv: TSX }).catch((e: unknown) => e);
    expect(threadError).toBeInstanceOf(BackupError);
    expect((threadError as BackupError).code).toBe((inlineError as BackupError).code);

    const notDb = join(dir, 'notdb.db');
    writeFileSync(notDb, 'this is not a database, just some text '.repeat(200));
    const e1 = await verifyDatabaseFileOffThread(notDb, { execArgv: TSX }).catch((e: unknown) => e);
    expect((e1 as BackupError).code).toBe('NOT_A_BACKUP');

    const e2 = await verifyDatabaseFileOffThread(join(dir, 'missing.db'), { execArgv: TSX }).catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(BackupError);
    expect((e2 as BackupError).code).toBe('NOT_A_BACKUP');
  }, 60_000);

  it('if the worker itself cannot run, the copy is checked here instead: a backup is never lost or left unchecked because of it', async () => {
    const broken = ['--import', join(dir, 'this-file-does-not-exist.mjs')];
    await expect(verifyDatabaseFileOffThread(small, { execArgv: broken })).resolves.toBeUndefined();
    const notDb = join(dir, 'notdb2.db');
    writeFileSync(notDb, 'not a database '.repeat(300));
    const err = await verifyDatabaseFileOffThread(notDb, { execArgv: broken }).catch((e: unknown) => e);
    expect((err as BackupError).code).toBe('NOT_A_BACKUP'); // a real problem with the copy is still reported
  }, 30_000);

  it('a check that takes too long fails the backup instead of waiting for ever', async () => {
    const err = await verifyDatabaseFileOffThread(big, { execArgv: TSX, timeoutMs: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackupError);
    expect((err as BackupError).code).toBe('INTEGRITY');
    expect((err as BackupError).message).toMatch(/too long/);
  }, 30_000);
});

describe.skipIf(sqliteOnly)('US-30: createBackup holds the thread far less with the worker', () => {
  it('a backup of a database that takes a while to check: the longest hold is a fraction of the inline one', async () => {
    const bigLive = openDatabase(big);
    try {
      const inline = await longestBlock(() => createBackup(bigLive, { dir: join(dir, 'big-inline') }));
      // A stall of the whole machine (another process busy) only ever makes a hold LONGER, so the best of three is what the code itself does:
      // the test was failing at random on a loaded PC with a single measurement.
      let threaded = Infinity;
      for (let i = 0; i < 3 && threaded >= inline * 0.6; i++) {
        threaded = Math.min(
          threaded,
          await longestBlock(() => createBackup(bigLive, { dir: join(dir, `big-thread-${i}`), verifyOffThread: true, execArgv: TSX })),
        );
      }
      expect(inline).toBeGreaterThan(150);
      expect(threaded).toBeLessThan(inline * 0.6);
    } finally {
      bigLive.close();
    }
  }, 90_000);
});

describe.skipIf(sqliteOnly)('US-30: a backup made with the worker is a normal backup', () => {
  it('plain: a self-contained file that restores', async () => {
    const r = await createBackup(live, { dir: join(dir, 'plain'), verifyOffThread: true, execArgv: TSX });
    expect(r.encrypted).toBe(false);
    const target = join(dir, 'restored-plain.db');
    await restoreBackup({ from: r.path, to: target });
    verifyDatabaseFile(target);
  }, 30_000);

  it('encrypted: it restores with the passphrase, and follows the documented format (key = scrypt(passphrase, salt), AES-256-GCM)', async () => {
    const r = await createBackup(live, { dir: join(dir, 'enc'), passphrase: PASS, verifyOffThread: true, execArgv: TSX });
    expect(r.encrypted).toBe(true);
    await restoreBackup({ from: r.path, to: join(dir, 'restored-enc.db'), passphrase: PASS });
    verifyDatabaseFile(join(dir, 'restored-enc.db'));

    // Decrypt it by hand the way the format is written down (docs/07), with the SYNCHRONOUS scrypt a backup made before this change used.
    const file = readFileSync(r.path);
    expect(file.subarray(0, 8).toString('latin1')).toBe('POSBK1\0\0');
    const salt = file.subarray(8, 24);
    const iv = file.subarray(24, 36);
    const tag = file.subarray(file.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(PASS, salt, 32), iv);
    decipher.setAAD(file.subarray(0, 8));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(file.subarray(36, file.length - 16)), decipher.final()]);
    expect(plain.subarray(0, 15).toString('latin1')).toBe('SQLite format 3'); // an ordinary SQLite file
  }, 30_000);

  it('a wrong passphrase still changes nothing', async () => {
    const r = await createBackup(live, { dir: join(dir, 'enc2'), passphrase: PASS, verifyOffThread: true, execArgv: TSX });
    const target = join(dir, 'never.db');
    await expect(restoreBackup({ from: r.path, to: target, passphrase: 'a different passphrase!' })).rejects.toMatchObject({
      code: 'WRONG_PASSPHRASE_OR_DAMAGED',
    });
  }, 30_000);
});

describe.skipIf(sqliteOnly)('US-30: the running server uses the worker, the tests do not', () => {
  it('on by default in the server; off when the reports are inline (tests); a test may choose', async () => {
    const inline = await startCtx(); // tests run reports inline, so the backup check is inline too (vitest cannot load TypeScript in a worker)
    const threaded = await startCtx({ reports: { worker: true, execArgv: TSX } });
    const chosen = await startCtx({ backup: { verifyOffThread: false } });
    try {
      expect(inline.app.backups.settings.verifyOffThread).toBe(false);
      expect(threaded.app.backups.settings.verifyOffThread).toBe(true);
      expect(chosen.app.backups.settings.verifyOffThread).toBe(false);
    } finally {
      await inline.close();
      await threaded.close();
      await chosen.close();
    }
  }, 30_000);
});
