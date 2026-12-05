import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@pos/core/adapter';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { MIGRATIONS_DIR } from '../../src/db/migrate';
import { openTestDatabase, testServers } from '../helpers/databases';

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

// What differs ON PURPOSE (each with its reason):
// - the case-insensitive unique names (SQLite: COLLATE NOCASE on the column) are a unique index on lower(name) on PostgreSQL
const BY_DESIGN_UNIQUE = ['users(username)'];
const BY_DESIGN_INDEXES = ['ux_users_username_lower'];

describe('the migration folders agree (US-OPS-db)', () => {
  const sqlite = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  it('PostgreSQL has a baseline that stands for the SQLite migrations up to a number, and a twin for every later one', () => {
    const pg = readdirSync(join(MIGRATIONS_DIR, 'postgres'))
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort();
    const baseline = pg.find((f) => /_baseline\.sql$/.test(f));
    expect(baseline, 'a baseline migration in migrations/postgres').toBeDefined();
    const upTo = Number(baseline!.slice(0, 4));
    const later = sqlite.filter((f) => Number(f.slice(0, 4)) > upTo).map((f) => f.slice(0, 4));
    const have = pg.filter((f) => f !== baseline).map((f) => f.slice(0, 4));
    expect(have, `every SQLite migration after ${upTo} needs a PostgreSQL migration with the same number`).toEqual(later);
  });
});

(servers.postgres ? describe : describe.skip)('PostgreSQL builds the same schema as SQLite (US-OPS-db)', () => {
  let lite: Shape;
  let pg: Shape;
  const cleanups: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    const a = await openTestDatabase('sqlite', servers);
    cleanups.push(a.cleanup);
    await migrateDatabase(a.db, migrationsDirFor(MIGRATIONS_DIR, 'sqlite'));
    lite = await sqliteShape(a.db);
    const b = await openTestDatabase('postgres', servers);
    cleanups.push(b.cleanup);
    await migrateDatabase(b.db, migrationsDirFor(MIGRATIONS_DIR, 'postgres'));
    pg = await postgresShape(b.db);
  });
  afterAll(async () => {
    for (const c of cleanups) await c();
  });

  it('the same tables, and in each the same columns with the same NOT NULLs', () => {
    expect(Object.keys(pg.columns).sort()).toEqual(Object.keys(lite.columns).sort());
    for (const t of Object.keys(lite.columns)) expect(pg.columns[t], t).toEqual(lite.columns[t]);
  });

  it('the same foreign keys', () => {
    const norm = (l: string[]) => l.map((x) => x.replace('(pk)', 'id')).sort();
    expect(norm(pg.foreignKeys)).toEqual(norm(lite.foreignKeys));
  });

  it('the same unique rules (except the case-insensitive names, which are an index on lower(name) here)', () => {
    expect([...pg.unique].sort()).toEqual(lite.unique.filter((u) => !BY_DESIGN_UNIQUE.includes(u)).sort());
  });

  it('the same hand-made indexes', () => {
    expect(pg.indexes.filter((i) => !BY_DESIGN_INDEXES.includes(i))).toEqual(lite.indexes);
    for (const i of BY_DESIGN_INDEXES) expect(pg.indexes).toContain(i);
  });

  it('the same 173 triggers: every append-only guard and every sync-capture trigger', () => {
    expect(pg.triggers).toEqual(lite.triggers);
    expect(pg.triggers.length).toBeGreaterThan(150);
  });
});
