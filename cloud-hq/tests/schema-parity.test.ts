import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@pos/core/adapter';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { MIGRATIONS_DIR } from '../src/db/migrate';
import { openTestDatabase, testServers } from './databases';

// (HQ's own copy of branch-server/tests/db/schema-parity.test.ts, for HQ's migrations.)
// The schemas the engines build must be the same schema (docs/25-database-engines.md §2): the same tables and columns, the same NOT NULLs,
// the same foreign keys, unique rules, indexes and triggers. SQLite is the original; every other engine is compared against it.
const servers = await testServers();
const FTS = /^products_fts/; // SQLite's search index: another engine searches another way

type Shape = {
  columns: Record<string, string[]>; // table -> "name:notnull"
  foreignKeys: string[]; // "table.col -> table.col"
  unique: string[]; // "table(col,col)"
  indexes: string[];
  triggers: string[];
};

async function sqliteShape(db: Database): Promise<Shape> {
  const shape: Shape = { columns: {}, foreignKeys: [], unique: [], indexes: [], triggers: [] };
  const tables = (
    await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  ).filter((t) => !FTS.test(t.name));
  for (const { name } of tables) {
    const cols = await db.all<{ name: string; notnull: number; pk: number }>(
      `SELECT name, "notnull", pk FROM pragma_table_info('${name}')`,
    );
    shape.columns[name] = cols.map((c) => `${c.name}:${c.notnull || c.pk ? 'NOT NULL' : 'NULL'}`).sort();
    for (const fk of await db.all<{ table: string; from: string; to: string | null }>(
      `SELECT "table", "from", "to" FROM pragma_foreign_key_list('${name}')`,
    ))
      shape.foreignKeys.push(`${name}.${fk.from} -> ${fk.table}.${fk.to ?? '(pk)'}`);
    for (const ix of await db.all<{ name: string; origin: string; unique: number }>(
      `SELECT name, origin, "unique" FROM pragma_index_list('${name}')`,
    )) {
      if (ix.origin !== 'u' && ix.origin !== 'pk') continue;
      const c = (await db.all<{ name: string }>(`SELECT name FROM pragma_index_info('${ix.name}') ORDER BY seqno`)).map((x) => x.name);
      if (ix.origin === 'u') shape.unique.push(`${name}(${c.join(',')})`);
    }
  }
  shape.indexes = (await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name"))
    .map((r) => r.name)
    .filter((n) => !FTS.test(n));
  shape.triggers = (await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name"))
    .map((r) => r.name)
    .filter((n) => !FTS.test(n));
  return shape;
}

async function postgresShape(db: Database): Promise<Shape> {
  const shape: Shape = { columns: {}, foreignKeys: [], unique: [], indexes: [], triggers: [] };
  const cols = await db.all<{ t: string; c: string; nn: string }>(
    "SELECT table_name AS t, column_name AS c, is_nullable AS nn FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position",
  );
  const pk = new Set(
    (
      await db.all<{ t: string; c: string }>(
        "SELECT tc.table_name AS t, kcu.column_name AS c FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY'",
      )
    ).map((r) => `${r.t}.${r.c}`),
  );
  for (const c of cols) (shape.columns[c.t] ??= []).push(`${c.c}:${c.nn === 'NO' || pk.has(`${c.t}.${c.c}`) ? 'NOT NULL' : 'NULL'}`);
  for (const t of Object.keys(shape.columns)) shape.columns[t]!.sort();
  for (const fk of await db.all<{ t: string; c: string; ft: string; fc: string }>(
    `SELECT cl.relname AS t, a.attname AS c, fcl.relname AS ft, fa.attname AS fc
       FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_class fcl ON fcl.oid = k.confrelid
       JOIN pg_namespace n ON n.oid = cl.relnamespace
       JOIN LATERAL unnest(k.conkey, k.confkey) AS u(ck, fk) ON true
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.ck
       JOIN pg_attribute fa ON fa.attrelid = k.confrelid AND fa.attnum = u.fk
      WHERE k.contype = 'f' AND n.nspname = 'public'`,
  ))
    shape.foreignKeys.push(`${fk.t}.${fk.c} -> ${fk.ft}.${fk.fc}`);
  for (const u of await db.all<{ t: string; cols: string }>(
    `SELECT cl.relname AS t, string_agg(a.attname, ',' ORDER BY x.ord) AS cols
       FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
       JOIN LATERAL unnest(k.conkey) WITH ORDINALITY AS x(attnum, ord) ON true
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = x.attnum
      WHERE k.contype = 'u' AND n.nspname = 'public' GROUP BY k.oid, cl.relname`,
  ))
    shape.unique.push(`${u.t}(${u.cols})`);
  // an index made by hand (not one a PRIMARY KEY or UNIQUE rule made on its own)
  shape.indexes = (
    await db.all<{ n: string }>(
      `SELECT i.relname AS n FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_namespace ns ON ns.oid = i.relnamespace
        WHERE ns.nspname = 'public' AND NOT x.indisprimary AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = x.indexrelid)`,
    )
  ).map((r) => r.n);
  shape.indexes.sort();
  shape.triggers = (await db.all<{ n: string }>('SELECT tgname AS n FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname')).map(
    (r) => r.n,
  );
  return shape;
}

async function mysqlShape(db: Database, handMade: string[] = []): Promise<Shape> {
  const shape: Shape = { columns: {}, foreignKeys: [], unique: [], indexes: [], triggers: [] };
  const cols = await db.all<{ t: string; c: string; nn: string }>(
    'SELECT table_name AS t, column_name AS c, is_nullable AS nn FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position',
  );
  for (const c of cols) (shape.columns[c.t] ??= []).push(`${c.c}:${c.nn === 'NO' ? 'NOT NULL' : 'NULL'}`);
  for (const t of Object.keys(shape.columns)) shape.columns[t]!.sort();
  for (const fk of await db.all<{ t: string; c: string; ft: string; fc: string }>(
    'SELECT table_name AS t, column_name AS c, referenced_table_name AS ft, referenced_column_name AS fc FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL',
  ))
    shape.foreignKeys.push(`${fk.t}.${fk.c} -> ${fk.ft}.${fk.fc}`);
  // a UNIQUE rule written on a column or as a constraint (not an index the migrations made by hand: those are named ix_ / ux_)
  const idx = await db.all<{ t: string; i: string; nonu: number; c: string }>(
    "SELECT table_name AS t, index_name AS i, non_unique AS nonu, GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ',') AS c FROM information_schema.statistics WHERE table_schema = DATABASE() AND index_name <> 'PRIMARY' GROUP BY table_name, index_name, non_unique",
  );
  for (const x of idx) {
    if (/^(ix|ux)_/.test(x.i) || handMade.includes(x.i)) shape.indexes.push(x.i);
    else if (x.nonu === 0) shape.unique.push(`${x.t}(${x.c})`);
  }
  shape.indexes.sort();
  shape.triggers = (
    await db.all<{ n: string }>(
      'SELECT trigger_name AS n FROM information_schema.triggers WHERE trigger_schema = DATABASE() ORDER BY trigger_name',
    )
  ).map((r) => r.n);
  return shape;
}

// What differs ON PURPOSE (each with its reason):
// - PostgreSQL: the case-insensitive unique names (SQLite: COLLATE NOCASE on the column) are a unique index on lower(name)
// - MySQL/MariaDB have no partial unique index with a condition: "one Walk-In customer" and "one open register per till" are two triggers each
//   (a trigger per insert and per update), so they are triggers here and not indexes
// HQ has no case-insensitive column (its names are stored lower-case), and one expression index: the delivery zone name is unique ignoring case
// (PostgreSQL keeps the index on lower(name); MySQL/MariaDB index a column with a case-insensitive collation instead, same name).
const PG_UNIQUE: string[] = [];
const PG_INDEXES: string[] = [];
const MYSQL_NOT_INDEXES = ['ux_hq_products_barcode_active', 'ux_alerts_unresolved'];
const MYSQL_EXTRA_TRIGGERS = [
  'ux_hq_products_barcode_active_ins',
  'ux_hq_products_barcode_active_upd',
  'ux_alerts_unresolved_ins',
  'ux_alerts_unresolved_upd',
];

describe('the migration folders agree (US-OPS-db)', () => {
  const sqlite = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  for (const engine of ['postgres', 'mysql']) {
    it(`${engine} has a baseline that stands for the SQLite migrations up to a number, and a twin for every later one`, () => {
      const own = readdirSync(join(MIGRATIONS_DIR, engine))
        .filter((f) => /^\d{4}_.+\.sql$/.test(f))
        .sort();
      const baseline = own.find((f) => /_baseline\.sql$/.test(f));
      expect(baseline, `a baseline migration in migrations/${engine}`).toBeDefined();
      const upTo = Number(baseline!.slice(0, 4));
      const later = sqlite.filter((f) => Number(f.slice(0, 4)) > upTo).map((f) => f.slice(0, 4));
      const have = own.filter((f) => f !== baseline).map((f) => f.slice(0, 4));
      expect(have, `every SQLite migration after ${upTo} needs a ${engine} migration with the same number`).toEqual(later);
    });
  }
});

const targets = [
  { name: 'PostgreSQL', flavour: 'postgres' as const, dir: 'postgres', shape: postgresShape },
  { name: 'MySQL 8', flavour: 'mysql' as const, dir: 'mysql', shape: mysqlShape },
  { name: 'MariaDB', flavour: 'mariadb' as const, dir: 'mysql', shape: mysqlShape },
];

describe.each(targets)('$name builds the same schema as SQLite (US-OPS-db)', ({ flavour, dir, shape }) => {
  (servers[flavour] ? describe : describe.skip)('shape', () => {
    let lite: Shape;
    let other: Shape;
    const cleanups: (() => Promise<void>)[] = [];
    const isPg = flavour === 'postgres';

    beforeAll(async () => {
      const a = await openTestDatabase('sqlite', servers);
      cleanups.push(a.cleanup);
      await migrateDatabase(a.db, migrationsDirFor(MIGRATIONS_DIR, 'sqlite'));
      lite = await sqliteShape(a.db);
      const b = await openTestDatabase(flavour, servers);
      cleanups.push(b.cleanup);
      await migrateDatabase(b.db, join(MIGRATIONS_DIR, dir));
      other = await shape(b.db, lite.indexes);
    });
    afterAll(async () => {
      for (const c of cleanups) await c();
    });

    it('the same tables, and in each the same columns with the same NOT NULLs', () => {
      expect(Object.keys(other.columns).sort()).toEqual(Object.keys(lite.columns).sort());
      for (const t of Object.keys(lite.columns)) expect(other.columns[t], t).toEqual(lite.columns[t]);
    });

    it('the same foreign keys', () => {
      const norm = (l: string[]) => l.map((x) => x.replace('(pk)', 'id')).sort();
      expect(norm(other.foreignKeys)).toEqual(norm(lite.foreignKeys));
    });

    it('the same unique rules' + (isPg ? ' (except the case-insensitive names, which are an index on lower(name) there)' : ''), () => {
      expect([...other.unique].sort()).toEqual(lite.unique.filter((u) => !(isPg && PG_UNIQUE.includes(u))).sort());
    });

    it('the same hand-made indexes', () => {
      if (isPg) {
        expect(other.indexes.filter((i) => !PG_INDEXES.includes(i))).toEqual(lite.indexes);
        for (const i of PG_INDEXES) expect(other.indexes).toContain(i);
      } else {
        expect(other.indexes).toEqual(lite.indexes.filter((i) => !MYSQL_NOT_INDEXES.includes(i)));
      }
    });

    it(
      'the same triggers: every append-only guard and every sync-capture trigger' +
        (isPg ? '' : ' (and the four that stand for two partial unique indexes)'),
      () => {
        const expected = isPg ? lite.triggers : [...lite.triggers, ...MYSQL_EXTRA_TRIGGERS].sort();
        expect([...other.triggers].sort()).toEqual([...expected].sort());
        expect(other.triggers.length).toBeGreaterThanOrEqual(lite.triggers.length);
      },
    );
  });
});
