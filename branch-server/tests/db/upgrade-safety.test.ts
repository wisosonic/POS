import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateFrom, DatabaseNewerError } from '@pos/core/migrate';
import { restoreBackup } from '../../src/backup/backup';
import { openDatabase } from '../../src/db/open';
import { migrate } from '../../src/db/migrate';

// Upgrading the software (docs/07 §5, docs/PLAN-MULTI-BRANCH.md "update safety"): a copy of the database is made before the first
// pending migration, and a database made by a NEWER version is refused instead of being run by old code.
const REAL = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'db', 'migrations');

let dir: string;
let migrations: string; // a small folder of our own, so the test controls what is "pending"
let file: string;
let copies: string;

const write = (name: string, sql: string) => writeFileSync(join(migrations, name), sql);
const rows = (db: string, sql: string) => {
  const d = openDatabase(db);
  try {
    return d.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    d.close();
  }
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pos-upgrade-'));
  migrations = join(dir, 'migrations');
  mkdirSync(migrations);
  file = join(dir, 'pos.db');
  copies = join(dir, 'pre-upgrade');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('US-ops: a copy before an upgrade changes the database', () => {
  it('a brand new database is not copied (there is nothing to lose)', () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    expect(migrateFrom(migrations, file, { upgradeCopyDir: copies })).toEqual(['0001_a.sql']);
    expect(existsSync(copies)).toBe(false);
  });

  it('an up to date database is not copied again (a restart of the same version makes no copy)', () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    migrateFrom(migrations, file);
    expect(migrateFrom(migrations, file, { upgradeCopyDir: copies })).toEqual([]);
    expect(existsSync(copies)).toBe(false);
  });

  it('an existing database gets one copy, as it was BEFORE the new migration, named after the last migration it had', () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT);');
    migrateFrom(migrations, file);
    const d = openDatabase(file);
    d.prepare(`INSERT INTO a (v) VALUES ('sale 1')`).run();
    d.close();

    write('0002_b.sql', "CREATE TABLE b (id INTEGER PRIMARY KEY); INSERT INTO a (v) VALUES ('from 0002');");
    expect(migrateFrom(migrations, file, { upgradeCopyDir: copies, now: new Date('2026-11-29T10:20:30Z') })).toEqual(['0002_b.sql']);

    const made = readdirSync(copies);
    expect(made).toEqual(['pre-upgrade-20261129-102030-0001_a.db']);
    const copy = join(copies, made[0]!);
    expect(rows(copy, 'SELECT v FROM a')).toEqual([{ v: 'sale 1' }]); // the data as it was
    expect(rows(copy, `SELECT name FROM sqlite_master WHERE name = 'b'`)).toEqual([]); // before the upgrade
    expect(rows(file, 'SELECT v FROM a ORDER BY id').map((r) => r.v)).toEqual(['sale 1', 'from 0002']); // and the real one upgraded
  });

  it('only the newest copies are kept', () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    migrateFrom(migrations, file);
    for (let n = 2; n <= 5; n++) {
      write(`000${n}_m.sql`, `CREATE TABLE m${n} (id INTEGER PRIMARY KEY);`);
      migrateFrom(migrations, file, { upgradeCopyDir: copies, keepUpgradeCopies: 2, now: new Date(Date.UTC(2026, 10, 29, 10, n)) });
    }
    expect(readdirSync(copies)).toHaveLength(2);
    expect(readdirSync(copies).sort()[1]).toContain('0004_m'); // the last copy was made before 0005 was applied
  });

  it('if the copy cannot be made nothing is migrated', () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    migrateFrom(migrations, file);
    write('0002_b.sql', 'CREATE TABLE b (id INTEGER PRIMARY KEY);');
    const blocked = join(dir, 'blocked');
    writeFileSync(blocked, 'a file where the folder should be');
    expect(() => migrateFrom(migrations, file, { upgradeCopyDir: join(blocked, 'x') })).toThrow();
    expect(rows(file, 'SELECT name FROM schema_migrations').map((r) => r.name)).toEqual(['0001_a.sql']);
  });

  it('a migration that fails leaves the database as it was, and the copy is there to go back to', () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    migrateFrom(migrations, file);
    write('0002_bad.sql', 'CREATE TABLE c (id INTEGER PRIMARY KEY); SELECT * FROM no_such_table;');
    expect(() => migrateFrom(migrations, file, { upgradeCopyDir: copies })).toThrow();
    expect(rows(file, 'SELECT name FROM schema_migrations').map((r) => r.name)).toEqual(['0001_a.sql']);
    expect(rows(file, `SELECT name FROM sqlite_master WHERE name = 'c'`)).toEqual([]);
    expect(readdirSync(copies)).toHaveLength(1);
  });

  it('going back: the copy is restored with the ordinary restore, and the OLD software starts on it again', async () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT);');
    migrateFrom(migrations, file);
    const d = openDatabase(file);
    d.prepare(`INSERT INTO a (v) VALUES ('sold before the upgrade')`).run();
    d.close();
    write('0002_b.sql', 'CREATE TABLE b (id INTEGER PRIMARY KEY);');
    migrateFrom(migrations, file, { upgradeCopyDir: copies });
    rmSync(join(migrations, '0002_b.sql')); // the old software is put back: it refuses the upgraded database...
    expect(() => migrateFrom(migrations, file)).toThrow(DatabaseNewerError);

    const copy = join(copies, readdirSync(copies)[0]!);
    const r = await restoreBackup({ from: copy, to: file, force: true }); // ...until the copy is restored (docs/07 §5)
    expect(r.previous).toBeDefined(); // the upgraded database is kept, never deleted
    expect(migrateFrom(migrations, file)).toEqual([]); // the old software starts
    expect(rows(file, 'SELECT v FROM a')).toEqual([{ v: 'sold before the upgrade' }]);
  });

  it('the real branch migrations: a database one migration behind is copied and then brought up to date', () => {
    const names = readdirSync(REAL)
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort();
    // build the database as the previous release left it: every migration but the newest
    const older = join(dir, 'older');
    mkdirSync(older);
    for (const n of names.slice(0, -1)) copyFileSync(join(REAL, n), join(older, n));
    migrateFrom(older, file);
    const applied = migrate(file, { upgradeCopyDir: copies });
    expect(applied).toEqual([names[names.length - 1]]);
    expect(readdirSync(copies)).toHaveLength(1);
  });
});

describe('US-ops: a database from a NEWER version is refused', () => {
  it('older software does not start on it, and changes nothing', () => {
    write('0001_a.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    write('0002_b.sql', 'CREATE TABLE b (id INTEGER PRIMARY KEY);');
    migrateFrom(migrations, file); // the newer version upgraded it
    rmSync(join(migrations, '0002_b.sql')); // now the OLDER software (which has no 0002) meets it
    write('0003_other.sql', 'CREATE TABLE should_not_exist (id INTEGER PRIMARY KEY);');

    let error: unknown;
    try {
      migrateFrom(migrations, file, { upgradeCopyDir: copies });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DatabaseNewerError);
    expect((error as DatabaseNewerError).code).toBe('DATABASE_NEWER_THAN_SOFTWARE');
    expect((error as DatabaseNewerError).unknown).toEqual(['0002_b.sql']);
    expect((error as Error).message).toMatch(/newer version/);
    expect(rows(file, `SELECT name FROM sqlite_master WHERE name = 'should_not_exist'`)).toEqual([]); // nothing applied
    expect(existsSync(copies)).toBe(false); // and no copy made either
  });

  it('the real folder knows every migration its own database has (a normal start is never refused)', () => {
    migrate(file);
    expect(() => migrate(file)).not.toThrow();
  });
});
