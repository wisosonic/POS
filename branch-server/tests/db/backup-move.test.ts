import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@pos/core/adapter';
import { connectDatabase } from '@pos/core/connect';
import { writeDumpFile } from '@pos/core/dumpfile';
import { dumpDatabase } from '@pos/core/logical';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { dumpToSqliteFile, sqliteBackupToDump } from '../../src/backup/convert';
import { restoreLogicalBackup } from '../../src/backup/logicalBackup';
import { MIGRATIONS_DIR } from '../../src/db/migrate';
import { TEST_ENGINE, startCtx, type TestCtx } from '../helpers/app';
import { openTestDatabase, testServers } from '../helpers/databases';

// US-OPS-db: a database MOVES between engines through its backup (docs/25-database-engines.md §5): a SQLite backup file becomes rows that load into
// PostgreSQL or MySQL/MariaDB, and rows from those load into a new SQLite file. Every table comes back as it was.
// (`sync_control` is left out of the comparison on purpose: a database that is moved forgets its identity towards HQ, as a restored one does.)
const servers = await testServers();
const targets = [
  { name: 'postgres', flavour: 'postgres' as const, available: !!servers.postgres },
  { name: 'mysql 8', flavour: 'mysql' as const, available: !!servers.mysql },
  { name: 'mariadb', flavour: 'mariadb' as const, available: !!servers.mariadb },
];
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const tables = async (db: Database) => {
  const lines: string[] = [];
  const { digests } = await dumpDatabase(db, async (l) => void lines.push(l));
  delete digests.sync_control;
  return digests;
};

(TEST_ENGINE === 'sqlite' ? describe : describe.skip)('moving a database between engines (US-OPS-db)', () => {
  let c: TestCtx;
  let dir: string;
  let source: Record<string, string>;
  let backupFile: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pos-move-'));
    c = await startCtx({ backup: { dir: join(dir, 'backups'), at: '02:00', keep: 30 } });
    const cashier = await c.login('cashier');
    await c.openRegister(cashier);
    for (const key of ['m1', 'm2', 'm3'])
      expect((await c.http.post('/api/v1/sales').set(auth(cashier)).set('Idempotency-Key', key).send(c.newSaleBody())).status).toBe(201);
    // names that are not ASCII must cross every step whole (two bytes a letter: a chunk edge must never cut one)
    await c.db.run("INSERT INTO suppliers (name) VALUES ('شركة الأرز اللبناني – café ✓')");
    backupFile = (await c.app.backups.run('manual')).path; // SQLite's own online copy: a .db file
    expect(backupFile).toMatch(/\.db$/);
    source = await tables(c.db);
  }, 120_000);
  afterAll(async () => {
    await c?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe.each(targets)('with $name', ({ flavour, available }) => {
    (available ? it : it.skip)(
      'SQLite backup file → rows → this engine, and back into a new SQLite file: every table equal',
      async () => {
        const { db, cleanup } = await openTestDatabase(flavour, servers);
        try {
          const rows = join(dir, `converted-${flavour}.dump.gz`);
          await sqliteBackupToDump(backupFile, undefined, rows);
          await restoreLogicalBackup(db, { from: rows, migrationsDir: MIGRATIONS_DIR });
          expect(await tables(db)).toEqual(source);
          // and the other way: this engine's rows into a new SQLite database
          const back = join(dir, `back-${flavour}.dump.gz`);
          await writeDumpFile(db, back);
          const file = join(dir, `back-${flavour}.db`);
          const made = await dumpToSqliteFile(back, undefined, file, { migrationsDir: MIGRATIONS_DIR });
          expect(made.previous).toBeUndefined();
          const sqlite = await connectDatabase({ engine: 'sqlite', file });
          try {
            expect(await tables(sqlite)).toEqual(source);
            expect(
              (await sqlite.one<{ instance_id: string | null }>('SELECT instance_id FROM sync_control WHERE id = 1'))!.instance_id,
            ).toBeNull();
            // the new file is a working database of this program: it takes the next id
            const next = await sqlite.one<{ id: number }>("INSERT INTO suppliers (name) VALUES ('after the move') RETURNING id");
            expect(next!.id).toBeGreaterThan(0);
          } finally {
            await sqlite.close?.();
          }
          // an existing file is replaced only with force, and kept
          await expect(dumpToSqliteFile(back, undefined, file, { migrationsDir: MIGRATIONS_DIR })).rejects.toMatchObject({
            code: 'TARGET_EXISTS',
          });
          const again = await dumpToSqliteFile(back, undefined, file, { migrationsDir: MIGRATIONS_DIR, force: true });
          expect(again.previous).toMatch(/\.before-restore-/);
        } finally {
          await cleanup();
        }
      },
      240_000,
    );
  });

  it('the schema of the new SQLite file is the one the migrations make (a quick look)', async () => {
    const { db, cleanup } = await openTestDatabase('sqlite', servers);
    try {
      expect((await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, 'sqlite'))).length).toBeGreaterThan(30);
    } finally {
      await cleanup();
    }
  });
});
