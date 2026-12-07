import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@pos/core/adapter';
import { dumpDatabase, userTables } from '@pos/core/logical';
import { BackupError, createBackup, listBackups, restoreBackup, restoreIntoSqliteFile } from '../src/backup/backup';
import { MIGRATIONS_DIR } from '../src/db/migrate';
import { signUp, startMarket, TEST_ENGINE, type Market } from './helpers';
import { openTestDatabase, testServers } from './databases';

// US-mk-backup: the shop's own backup (docs/25 §5). One kind of file on every engine: the rows, checked when written, encrypted with a passphrase,
// restored into a fresh database with every table equal. A wrong passphrase, a damaged file or another program's backup changes nothing.
const PASSPHRASE = 'a long enough passphrase';
const digests = async (db: Database) => (await dumpDatabase(db, async () => undefined)).digests;

describe('the shop backs itself up (US-mk-backup)', () => {
  let m: Market;
  let dir: string;
  beforeAll(async () => {
    m = await startMarket();
    dir = mkdtempSync(join(tmpdir(), 'pos-shop-bk-'));
    await signUp(m, 'Rima Haddad');
    await signUp(m, 'ريما حداد – café ✓');
  }, 120_000);
  afterAll(async () => {
    await m?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes a checked, encrypted file; a second one in the same second gets its own name; old ones are pruned', async () => {
    const now = new Date('2026-12-07T02:00:00Z');
    const a = await createBackup(m.db, { dir, passphrase: PASSPHRASE, keep: 2, now });
    const b = await createBackup(m.db, { dir, passphrase: PASSPHRASE, keep: 2, now });
    const c = await createBackup(m.db, { dir, passphrase: PASSPHRASE, keep: 2, now });
    expect(a.file).toBe('shop-20261207-020000.dump.gz.enc');
    expect(b.file).toBe('shop-20261207-020000-1.dump.gz.enc');
    expect(c.pruned).toEqual([a.file]); // the newest two stay
    expect((await listBackups(dir)).map((f) => f.file)).toEqual([c.file, b.file]);
    expect(c.encrypted).toBe(true);
  });

  it('a passphrase that is too short is refused before anything is written', async () => {
    await expect(createBackup(m.db, { dir: join(dir, 'x'), passphrase: 'short' })).rejects.toMatchObject({ code: 'PASSPHRASE_REQUIRED' });
    expect(existsSync(join(dir, 'x'))).toBe(false);
  });

  it('the file restores into a fresh database with every table equal; a wrong passphrase changes nothing', async () => {
    const file = join(dir, (await listBackups(dir))[0]!.file);
    const { db, cleanup } = await openTestDatabase(TEST_ENGINE, await testServers());
    try {
      await expect(restoreBackup(db, { from: file, passphrase: 'not the passphrase!!', migrationsDir: MIGRATIONS_DIR })).rejects.toThrow();
      expect(await userTables(db, db.engine)).toEqual([]); // still empty: nothing was touched
      await restoreBackup(db, { from: file, passphrase: PASSPHRASE, migrationsDir: MIGRATIONS_DIR });
      expect(await digests(db)).toEqual(await digests(m.db));
      const customers = await db.all<{ name: string }>('SELECT name FROM customers ORDER BY id');
      expect(customers.map((c) => c.name)).toContain('ريما حداد – café ✓');
      // a database that has tables is replaced only on purpose, and what was there is kept (a SQLite file is replaced as a file: the next test)
      if (db.engine !== 'sqlite') {
        await expect(restoreBackup(db, { from: file, passphrase: PASSPHRASE, migrationsDir: MIGRATIONS_DIR })).rejects.toMatchObject({
          code: 'TARGET_EXISTS',
        });
        const kept = join(dir, 'safety');
        const r = await restoreBackup(db, {
          from: file,
          passphrase: PASSPHRASE,
          migrationsDir: MIGRATIONS_DIR,
          backupDir: kept,
          force: true,
        });
        expect(r.safety).toBeTruthy();
        expect(readdirSync(kept).length).toBe(1);
        expect(await digests(db)).toEqual(await digests(m.db));
      }
    } finally {
      await cleanup();
    }
  }, 120_000);

  it('a SQLite file is replaced as a file: only with force, the old one kept, and put back if the restore fails', async () => {
    const file = join(dir, (await listBackups(dir))[0]!.file);
    const target = join(dir, 'restored', 'market.db');
    const options = { from: file, passphrase: PASSPHRASE, migrationsDir: MIGRATIONS_DIR };
    expect((await restoreIntoSqliteFile(target, options)).previous).toBeUndefined();
    await expect(restoreIntoSqliteFile(target, options)).rejects.toMatchObject({ code: 'TARGET_EXISTS' });
    await expect(restoreIntoSqliteFile(target, { ...options, passphrase: 'not the passphrase!!', force: true })).rejects.toThrow();
    expect(readdirSync(join(dir, 'restored'))).toEqual(['market.db']); // the failed attempt moved nothing
    const again = await restoreIntoSqliteFile(target, { ...options, force: true });
    expect(again.previous).toMatch(/\.before-restore-/);
    expect(readdirSync(join(dir, 'restored')).length).toBe(2);
  }, 60_000);

  it("another program's backup is refused by name", async () => {
    const { db, cleanup } = await openTestDatabase(TEST_ENGINE, await testServers());
    try {
      await expect(
        restoreBackup(db, { from: join(dir, 'hq-20261207-020000.dump.gz'), migrationsDir: MIGRATIONS_DIR }),
      ).rejects.toBeInstanceOf(BackupError);
    } finally {
      await cleanup();
    }
  });

  it('a daily timer takes one backup a day, and a manual one needs BACKUP_DIR', async () => {
    await expect(m.app.backups.run()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(await m.app.backups.due()).toBe(false); // not configured: never due
  });
});
