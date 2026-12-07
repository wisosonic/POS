import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dumpDatabase } from '@pos/core/logical';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { BackupError } from '../src/backup/backup';
import { restoreLogicalBackup } from '../src/backup/logicalBackup';
import { MIGRATIONS_DIR } from '../src/db/migrate';
import { TEST_ENGINE, openTestDatabase, testServers } from './databases';
import { adminAuth, startHq, type Hq } from './helpers';

// US-OPS-db: HQ's database on PostgreSQL or MySQL/MariaDB is backed up as rows by HQ itself (docs/25-database-engines.md §5), through the same
// /backups routes, and the restore command puts the data back. (On SQLite the backup is its own online copy: tests/backup.test.ts.)
const SERVER = TEST_ENGINE !== 'sqlite';
const PASS = 'a long enough passphrase';
const api = '/api/v1';

const digests = async (db: Hq['db']) => {
  const lines: string[] = [];
  return (await dumpDatabase(db, async (l) => void lines.push(l))).digests;
};

(SERVER ? describe : describe.skip)('HQ backups of a server engine', () => {
  let hq: Hq;
  let dir: string;
  let file: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'hq-bk-'));
    hq = await startHq({ backup: { dir: join(dir, 'backups'), passphrase: PASS, keep: 30 } });
    // some history: a branch, a rate, a product
    await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'BK1', name: 'Backup shop' });
    expect((await hq.http.post(`${api}/exchange-rates`).set(adminAuth).send({ rateLbpPerUsd: 89000 })).status).toBe(201);
  }, 120_000);
  afterAll(async () => {
    await hq?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is configured, an admin takes one: rows, gzipped, encrypted, listed', async () => {
    const res = await hq.http.post(`${api}/backups`).set(adminAuth);
    expect(res.status).toBe(201);
    file = res.body.file;
    expect(file).toMatch(/^hq-\d{8}-\d{6}\.dump\.gz\.enc$/);
    expect(res.body.encrypted).toBe(true);
    const list = (await hq.http.get(`${api}/backups`).set(adminAuth)).body;
    expect(list.files.map((f: { file: string }) => f.file)).toContain(file);
    expect(readFileSync(join(dir, 'backups', file)).includes('Backup shop')).toBe(false); // nothing in the clear
  }, 120_000);

  it('the restore command loads it into an empty database of any engine: HQ comes back as it was', async () => {
    const servers = await testServers();
    const { db, cleanup } = await openTestDatabase(TEST_ENGINE, servers);
    try {
      const r = await restoreLogicalBackup(db, { from: join(dir, 'backups', file), passphrase: PASS, migrationsDir: MIGRATIONS_DIR });
      expect(r.safety).toBeUndefined(); // nothing was there to keep
      expect(await digests(db)).toEqual(await digests(hq.db));
      // a database that already has tables is not replaced without --force, and nothing changes
      await expect(
        restoreLogicalBackup(db, { from: join(dir, 'backups', file), passphrase: PASS, migrationsDir: MIGRATIONS_DIR }),
      ).rejects.toBeInstanceOf(BackupError);
      // with force a copy of what is there is written first
      const forced = await restoreLogicalBackup(db, {
        from: join(dir, 'backups', file),
        passphrase: PASS,
        migrationsDir: MIGRATIONS_DIR,
        backupDir: join(dir, 'safety'),
        force: true,
      });
      expect(forced.safety).toMatch(/\.dump\.gz\.enc$/);
      expect(await digests(db)).toEqual(await digests(hq.db));
    } finally {
      await cleanup();
    }
  }, 180_000);

  it('a damaged backup is refused before anything is touched', async () => {
    const servers = await testServers();
    const { db, cleanup } = await openTestDatabase(TEST_ENGINE, servers);
    try {
      await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
      const before = await digests(db);
      const path = join(dir, 'backups', file);
      const bytes = readFileSync(path);
      const bad = join(dir, 'backups', 'hq-20000101-000000.dump.gz.enc');
      bytes[bytes.length - 40] = bytes[bytes.length - 40]! ^ 0xff;
      writeFileSync(bad, bytes);
      await expect(
        restoreLogicalBackup(db, { from: bad, passphrase: PASS, migrationsDir: MIGRATIONS_DIR, force: true }),
      ).rejects.toBeDefined();
      expect(await digests(db)).toEqual(before); // untouched: the check happens before the wipe
      await expect(
        restoreLogicalBackup(db, { from: path, passphrase: 'the wrong passphrase!', migrationsDir: MIGRATIONS_DIR, force: true }),
      ).rejects.toBeDefined();
      expect(await digests(db)).toEqual(before);
    } finally {
      await cleanup();
    }
  }, 120_000);
});
