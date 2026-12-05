import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DatabaseNewerError, migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { openTestDatabase, testServers } from '../helpers/databases';

// The migration runner through the adapter, on every engine (docs/25-database-engines.md §2): pending files applied in order and recorded,
// a second run does nothing, a database from NEWER software is refused, and where DDL can be rolled back a failing migration leaves nothing.
const servers = await testServers();
const engines = [
  { name: 'sqlite', flavour: 'sqlite' as const, available: true, transactionalDdl: true },
  { name: 'postgres', flavour: 'postgres' as const, available: !!servers.postgres, transactionalDdl: true },
  { name: 'mysql 8', flavour: 'mysql' as const, available: !!servers.mysql, transactionalDdl: false },
  { name: 'mariadb', flavour: 'mariadb' as const, available: !!servers.mariadb, transactionalDdl: false },
];

const folder = mkdtempSync(join(tmpdir(), 'pos-migrations-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const migrations = (name: string, files: Record<string, string>) => {
  const dir = join(folder, name);
  mkdirSync(dir, { recursive: true });
  for (const [f, sql] of Object.entries(files)) writeFileSync(join(dir, f), sql);
  return dir;
};

describe.each(engines)('migrations on $name', ({ flavour, available, transactionalDdl }) => {
  (available ? describe : describe.skip)('runner', () => {
    it('applies the pending files in order, records them, and a second run changes nothing', async () => {
      const { db, cleanup } = await openTestDatabase(flavour, servers);
      try {
        const dir = migrations(`ok-${flavour}`, {
          '0001_things.sql':
            "CREATE TABLE things (id BIGINT NOT NULL PRIMARY KEY, name VARCHAR(100) NOT NULL);\nINSERT INTO things (id, name) VALUES (1, 'first');",
          '0002_more.sql':
            "CREATE TABLE more (id BIGINT NOT NULL PRIMARY KEY);\nINSERT INTO more (id) VALUES (7);\nINSERT INTO things (id, name) VALUES (2, 'second');",
        });
        expect(await migrateDatabase(db, dir)).toEqual(['0001_things.sql', '0002_more.sql']);
        expect((await db.one<{ n: number }>('SELECT COUNT(*) AS n FROM things'))!.n).toBe(2);
        expect((await db.all<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).map((r) => r.name)).toEqual([
          '0001_things.sql',
          '0002_more.sql',
        ]);
        expect(await migrateDatabase(db, dir)).toEqual([]);
      } finally {
        await cleanup();
      }
    });

    it('a database made by newer software is refused and nothing changes', async () => {
      const { db, cleanup } = await openTestDatabase(flavour, servers);
      try {
        const dir = migrations(`newer-${flavour}`, { '0001_a.sql': 'CREATE TABLE a (id BIGINT NOT NULL PRIMARY KEY);' });
        await migrateDatabase(db, dir);
        await db.run('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', [
          '0009_from_the_future.sql',
          new Date().toISOString(),
        ]);
        const older = migrations(`older-${flavour}`, {
          '0001_a.sql': 'CREATE TABLE a (id BIGINT NOT NULL PRIMARY KEY);',
          '0002_b.sql': 'CREATE TABLE b (id BIGINT NOT NULL PRIMARY KEY);',
        });
        await expect(migrateDatabase(db, older)).rejects.toBeInstanceOf(DatabaseNewerError);
        await expect(db.one('SELECT 1 FROM b')).rejects.toBeInstanceOf(Error); // 0002 was not applied
      } finally {
        await cleanup();
      }
    });

    it('the copy hook runs before the first pending migration of a database that has some, and a hook that fails stops the upgrade', async () => {
      const { db, cleanup } = await openTestDatabase(flavour, servers);
      try {
        const one = migrations(`hook1-${flavour}`, { '0001_a.sql': 'CREATE TABLE a (id BIGINT NOT NULL PRIMARY KEY);' });
        const seen: string[] = [];
        await migrateDatabase(db, one, { beforeUpgrade: async (last) => void seen.push(last) });
        expect(seen).toEqual([]); // a brand new database has nothing to lose
        const two = migrations(`hook2-${flavour}`, {
          '0001_a.sql': 'CREATE TABLE a (id BIGINT NOT NULL PRIMARY KEY);',
          '0002_b.sql': 'CREATE TABLE b (id BIGINT NOT NULL PRIMARY KEY);',
        });
        await expect(
          migrateDatabase(db, two, {
            beforeUpgrade: async () => {
              throw new Error('no space for the copy');
            },
          }),
        ).rejects.toThrow('no space for the copy');
        await expect(db.one('SELECT 1 FROM b')).rejects.toBeInstanceOf(Error);
        await migrateDatabase(db, two, { beforeUpgrade: async (last) => void seen.push(last) });
        expect(seen).toEqual(['0001_a.sql']);
      } finally {
        await cleanup();
      }
    });

    (transactionalDdl ? it : it.skip)('a migration that fails halfway leaves nothing of itself behind', async () => {
      const { db, cleanup } = await openTestDatabase(flavour, servers);
      try {
        const dir = migrations(`fail-${flavour}`, {
          '0001_a.sql': 'CREATE TABLE a (id BIGINT NOT NULL PRIMARY KEY);',
          '0002_bad.sql': 'CREATE TABLE half (id BIGINT NOT NULL PRIMARY KEY);\nINSERT INTO nowhere (id) VALUES (1);',
        });
        await expect(migrateDatabase(db, dir)).rejects.toBeInstanceOf(Error);
        await expect(db.one('SELECT 1 FROM half')).rejects.toBeInstanceOf(Error);
        expect((await db.all<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name)).toEqual(['0001_a.sql']);
      } finally {
        await cleanup();
      }
    });
  });
});

describe('the migrations folder of an engine', () => {
  it('SQLite uses the folder itself; the others need their own sub-folder and say so when it is missing', () => {
    const base = migrations('base', { '0001_a.sql': 'SELECT 1;' });
    expect(migrationsDirFor(base, 'sqlite')).toBe(base);
    expect(() => migrationsDirFor(base, 'postgres')).toThrow(/no postgres migrations/);
    mkdirSync(join(base, 'mysql'));
    expect(migrationsDirFor(base, 'mysql')).toBe(join(base, 'mysql'));
  });
});
