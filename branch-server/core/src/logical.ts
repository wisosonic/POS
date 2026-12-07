import { createHash } from 'node:crypto';
import type { Database, Engine, Param, Queryable } from './adapter';

/**
 * The logical backup (docs/25-database-engines.md §5): every table of a database as rows, in an order a restore can load, written through
 * the adapter. It needs no `pg_dump` or `mysqldump` on the machine, and because it says nothing engine-specific it restores into ANY engine:
 * the same code is the backup of a PostgreSQL or MySQL/MariaDB database and the tool that moves a database from one engine to another.
 *
 * The dump is a sequence of text lines (JSON):
 *   {"format":1,"engine":"postgres","schema":"0035","createdAt":"...","tables":["units","products",...]}   what and in which order
 *   {"table":"products","columns":["id","name",...]}                                                  a table begins
 *   {"rows":[[1,"Rice",...],[2,"Milk",...]]}                                                           up to a page of its rows (a value is a number, a
 *                                                                                                      string, null, or {"$b":"<base64>"} for bytes)
 *   {"end":"products","count":1207,"digest":"0a1b..."}                                                 the table ends: how many rows, and their digest
 * The digest does not depend on the order of the rows, so two databases that hold the same rows give the same digest whatever they hold them in.
 */
export const DUMP_FORMAT = 1;
const MOD = 2n ** 48n;
const PAGE = 1000;

export class DumpError extends Error {
  constructor(
    readonly code: 'DUMP_INVALID' | 'DUMP_SCHEMA_MISMATCH' | 'DUMP_TABLE_UNKNOWN' | 'DUMP_COUNT_MISMATCH' | 'DUMP_TRUNCATED',
    message: string,
  ) {
    super(message);
  }
}

export type DumpManifest = { format: 1; engine: Engine; schema: string; createdAt: string; tables: string[] };
export type DumpReport = { manifest: DumpManifest; counts: Record<string, number>; digests: Record<string, string> };

// ------------------------------------------------------------------------------------------------------------- what a database holds

/** The tables of the program (not SQLite's own, not its search index, not the record of applied migrations). */
export async function userTables(q: Queryable, engine: Engine): Promise<string[]> {
  const rows =
    engine === 'sqlite'
      ? await q.all<{ n: string }>("SELECT name AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      : engine === 'postgres'
        ? await q.all<{ n: string }>(
            "SELECT table_name AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
          )
        : await q.all<{ n: string }>(
            "SELECT table_name AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY table_name",
          );
  return rows.map((r) => r.n).filter((n) => n !== 'schema_migrations' && !/^products_fts(_|$)/.test(n));
}

/** The columns of a table, in their order. */
export async function columnsOf(q: Queryable, engine: Engine, table: string): Promise<string[]> {
  const rows =
    engine === 'sqlite'
      ? await q.all<{ n: string }>(`SELECT name AS n FROM pragma_table_info('${table}') ORDER BY cid`)
      : engine === 'postgres'
        ? await q.all<{ n: string }>(
            "SELECT column_name AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? ORDER BY ordinal_position",
            [table],
          )
        : await q.all<{ n: string }>(
            'SELECT column_name AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position',
            [table],
          );
  return rows.map((r) => r.n);
}

async function foreignKeyEdges(q: Queryable, engine: Engine, tables: string[]): Promise<[string, string][]> {
  // [child, parent]
  if (engine === 'sqlite') {
    const edges: [string, string][] = [];
    for (const t of tables)
      for (const r of await q.all<{ p: string }>(`SELECT DISTINCT "table" AS p FROM pragma_foreign_key_list('${t}')`)) edges.push([t, r.p]);
    return edges;
  }
  const rows =
    engine === 'postgres'
      ? await q.all<{ c: string; p: string }>(
          "SELECT DISTINCT cl.relname AS c, pcl.relname AS p FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_class pcl ON pcl.oid = k.confrelid JOIN pg_namespace n ON n.oid = cl.relnamespace WHERE k.contype = 'f' AND n.nspname = 'public'",
        )
      : await q.all<{ c: string; p: string }>(
          'SELECT DISTINCT table_name AS c, referenced_table_name AS p FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL',
        );
  return rows.map((r) => [r.c, r.p]);
}

/** The tables, a table after every table it points at (so rows can be loaded in this order and deleted in the opposite one). */
export async function tableOrder(q: Queryable, engine: Engine): Promise<string[]> {
  const tables = await userTables(q, engine);
  const known = new Set(tables);
  const parents = new Map<string, Set<string>>(tables.map((t) => [t, new Set()]));
  for (const [child, parent] of await foreignKeyEdges(q, engine, tables))
    if (child !== parent && known.has(child) && known.has(parent)) parents.get(child)!.add(parent);
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (t: string) => {
    if (seen.has(t)) return;
    seen.add(t);
    for (const p of [...parents.get(t)!].sort()) visit(p);
    out.push(t);
  };
  for (const t of tables) visit(t);
  return out;
}

/** The number of the last migration the database has (`0035` for both `0035_hq_staff.sql` and `0035_baseline.sql`). */
export async function schemaVersion(q: Queryable): Promise<string> {
  const row = await q.one<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1');
  const m = /^(\d{4})_/.exec(row?.name ?? '');
  if (!m) throw new DumpError('DUMP_SCHEMA_MISMATCH', 'The database has no applied migration: it is not a database of this program.');
  return m[1]!;
}

// ------------------------------------------------------------------------------------------------------------------------ cells

type Cell = number | string | null | { $b: string };

function encodeCell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return v;
  if (typeof v === 'bigint') {
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER))
      throw new DumpError('DUMP_INVALID', 'A number is too large to be saved exactly.');
    return Number(v);
  }
  if (v instanceof Uint8Array) return { $b: Buffer.from(v).toString('base64') };
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new DumpError('DUMP_INVALID', `A value of type ${typeof v} cannot be saved.`);
}

function decodeCell(c: Cell): Param {
  if (c !== null && typeof c === 'object') return Buffer.from(c.$b, 'base64');
  return c;
}

/** A digest of the rows that does not depend on their order: the sum of a hash of each row. */
class Digest {
  private sum = 0n;
  count = 0;
  add(row: Cell[]): void {
    this.count += 1;
    this.sum = (this.sum + BigInt(`0x${createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0, 12)}`)) % MOD;
  }
  get hex(): string {
    return this.sum.toString(16).padStart(12, '0');
  }
}

// ------------------------------------------------------------------------------------------------------------------------- dump

/**
 * Write the whole database through `write`, one line at a time (a line is awaited, so a slow file slows the dump instead of filling memory).
 * It reads inside `db.snapshot` where the engine has one (a view of one moment that does not stop the till selling); otherwise on the database itself.
 */
export async function dumpDatabase(db: Database, write: (line: string) => Promise<void>, opts: { now?: Date } = {}): Promise<DumpReport> {
  const run = async (q: Queryable): Promise<DumpReport> => {
    const order = await tableOrder(q, db.engine);
    const manifest: DumpManifest = {
      format: DUMP_FORMAT,
      engine: db.engine,
      schema: await schemaVersion(q),
      createdAt: (opts.now ?? new Date()).toISOString(),
      tables: order,
    };
    const counts: Record<string, number> = {};
    const digests: Record<string, string> = {};
    await write(JSON.stringify(manifest));
    for (const table of order) {
      const columns = await columnsOf(q, db.engine, table);
      await write(JSON.stringify({ table, columns }));
      const list = columns.map((c) => `"${c}"`).join(', ');
      const digest = new Digest();
      const emit = async (rows: Record<string, unknown>[]) => {
        const cells = rows.map((r) => columns.map((c) => encodeCell(r[c])));
        for (const row of cells) digest.add(row);
        if (cells.length) await write(JSON.stringify({ rows: cells }));
      };
      if (columns.includes('id')) {
        let after = Number.MIN_SAFE_INTEGER;
        for (;;) {
          const rows = await q.all<Record<string, unknown>>(`SELECT ${list} FROM "${table}" WHERE "id" > ? ORDER BY "id" LIMIT ${PAGE}`, [
            after,
          ]);
          if (rows.length === 0) break;
          await emit(rows);
          after = Number(rows[rows.length - 1]!.id);
          if (rows.length < PAGE) break;
        }
      } else await emit(await q.all<Record<string, unknown>>(`SELECT ${list} FROM "${table}"`));
      counts[table] = digest.count;
      digests[table] = digest.hex;
      await write(JSON.stringify({ end: table, count: digest.count, digest: digest.hex }));
    }
    return { manifest, counts, digests };
  };
  return db.snapshot ? db.snapshot(run) : run(db);
}

// -------------------------------------------------------------------------------------------------------------------------- load

const quoted = (t: string) => `"${t}"`;

/** MySQL/MariaDB: TRUNCATE ignores the guard triggers (they are for DELETE and UPDATE); foreign keys are switched off for the moment it takes. */
async function emptyTablesMysql(db: Database, order: string[]): Promise<void> {
  await db.script(`SET FOREIGN_KEY_CHECKS = 0; ${order.map((t) => `TRUNCATE TABLE ${quoted(t)};`).join(' ')} SET FOREIGN_KEY_CHECKS = 1;`);
}

/**
 * Empty every table inside the load's transaction (MySQL did it before the transaction, above). The append-only guards stop DELETE, so:
 * PostgreSQL uses TRUNCATE (which they do not see, and which a rollback undoes); SQLite sets its triggers aside, deletes, and puts them back.
 */
async function emptyTables(db: Database, tx: Queryable, order: string[]): Promise<void> {
  if (db.engine === 'mysql') return;
  if (db.engine === 'postgres') {
    await tx.script(`TRUNCATE ${order.map(quoted).join(', ')} RESTART IDENTITY`);
    return;
  }
  const triggers = await tx.all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'");
  for (const t of triggers) await tx.script(`DROP TRIGGER ${quoted(t.name)}`);
  for (const t of [...order].reverse()) await tx.run(`DELETE FROM ${quoted(t)}`);
  for (const t of triggers) await tx.script(t.sql);
}

/**
 * Load a dump into a database that holds the program's tables and NO data of its own (made by the migrations of the same schema number).
 * Everything happens in one transaction: it loads all of it or none of it. A branch's `sync_control` row (it says whether the branch records
 * for HQ, and it relaxes the "register must be open" rule while a restore runs) is put back last, as the dump had it.
 */
export async function loadDump(db: Database, lines: AsyncIterable<string>): Promise<DumpReport> {
  const it = lines[Symbol.asyncIterator]();
  const next = async (): Promise<unknown | null> => {
    for (;;) {
      const r = await it.next();
      if (r.done) return null;
      if (r.value.trim() === '') continue;
      try {
        return JSON.parse(r.value);
      } catch {
        throw new DumpError('DUMP_INVALID', 'The backup holds a line that is not readable.');
      }
    }
  };

  const first = (await next()) as DumpManifest | null;
  if (!first || first.format !== DUMP_FORMAT || !Array.isArray(first.tables))
    throw new DumpError('DUMP_INVALID', 'This is not a backup this program can read.');
  const manifest = first;
  const have = await schemaVersion(db);
  if (have !== manifest.schema)
    throw new DumpError(
      'DUMP_SCHEMA_MISMATCH',
      `The backup was made by schema ${manifest.schema} and this database is at ${have}: install the software of the same version (or its migrations) first.`,
    );

  const counts: Record<string, number> = {};
  const digests: Record<string, string> = {};
  const order = await tableOrder(db, db.engine);
  // MySQL/MariaDB commit a TRUNCATE at once and cannot take it back: it happens here, after the checks above and before the transaction, so a
  // restore keeps a copy of what was there (the callers do) and checks the whole backup first (validateDump / verifyDumpFile).
  if (db.engine === 'mysql') await emptyTablesMysql(db, order);
  await db.tx(async (tx) => {
    const present = new Set(await userTables(tx, db.engine));
    for (const t of manifest.tables)
      if (!present.has(t)) throw new DumpError('DUMP_TABLE_UNKNOWN', `The backup has the table "${t}", which this database does not have.`);
    // start empty: the migrations leave a few rows (a branch, a till, counters, HQ's units and their change-log lines). A table the backup does not
    // name is emptied too. History tables refuse DELETE, so each engine empties them the way it allows (see emptyTables).
    await emptyTables(db, tx, order);
    const hasControl = present.has('sync_control');
    if (hasControl) await tx.run("INSERT INTO sync_control (id, capture, down_cursor, restore_state) VALUES (1, 0, 0, 'running')");

    let control: { columns: string[]; rows: Param[][] } | null = null;
    for (;;) {
      const msg = (await next()) as Record<string, unknown> | null;
      if (msg === null) break;
      if (typeof msg.table !== 'string') throw new DumpError('DUMP_INVALID', 'The backup is out of order.');
      const table = msg.table;
      const columns = msg.columns as string[];
      const target = await columnsOf(tx, db.engine, table);
      if (columns.length !== target.length || columns.some((c) => !target.includes(c)))
        throw new DumpError('DUMP_SCHEMA_MISMATCH', `The columns of "${table}" in the backup are not the columns of this database.`);
      const digest = new Digest();
      const deferred = table === 'sync_control';
      if (deferred) control = { columns, rows: [] };
      const batchRows: Param[][] = [];
      const flush = async () => {
        if (batchRows.length === 0) return;
        const one = `(${columns.map(() => '?').join(', ')})`;
        await tx.run(
          `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES ${batchRows.map(() => one).join(', ')}`,
          batchRows.flat(),
        );
        batchRows.length = 0;
      };
      for (;;) {
        const m = (await next()) as Record<string, unknown> | null;
        if (m === null) throw new DumpError('DUMP_TRUNCATED', `The backup ends in the middle of the table "${table}".`);
        if (Array.isArray(m.rows)) {
          for (const row of m.rows as Cell[][]) {
            digest.add(row);
            const values = row.map(decodeCell);
            if (deferred) control!.rows.push(values);
            else {
              batchRows.push(values);
              if (batchRows.length >= 100) await flush();
            }
          }
        } else if (m.end === table) {
          await flush();
          if (m.count !== digest.count || m.digest !== digest.hex)
            throw new DumpError(
              'DUMP_COUNT_MISMATCH',
              `The table "${table}" of the backup does not match what its own footer says: the backup is damaged.`,
            );
          counts[table] = digest.count;
          digests[table] = digest.hex;
          break;
        } else throw new DumpError('DUMP_INVALID', 'The backup is out of order.');
      }
    }
    for (const t of manifest.tables) if (!(t in counts)) throw new DumpError('DUMP_TRUNCATED', `The backup ends before the table "${t}".`);

    if (hasControl) {
      await tx.run('DELETE FROM sync_control');
      const c = control;
      if (c)
        for (const row of c.rows)
          await tx.run(
            `INSERT INTO sync_control (${c.columns.map((x) => `"${x}"`).join(', ')}) VALUES (${c.columns.map(() => '?').join(', ')})`,
            row,
          );
    }
    // PostgreSQL does not move an id counter when a row brings its own id
    if (db.engine === 'postgres')
      for (const t of manifest.tables) {
        const cols = await columnsOf(tx, 'postgres', t);
        if (cols.includes('id'))
          await tx.run(
            `SELECT setval(pg_get_serial_sequence('"${t}"', 'id'), GREATEST((SELECT COALESCE(MAX("id"), 0) FROM "${t}"), 1)) WHERE pg_get_serial_sequence('"${t}"', 'id') IS NOT NULL`,
          );
      }
    // what is there now is what the backup said
    for (const t of manifest.tables) {
      const n = (await tx.one<{ n: number }>(`SELECT COUNT(*) AS n FROM "${t}"`))!.n;
      if (Number(n) !== counts[t])
        throw new DumpError('DUMP_COUNT_MISMATCH', `After loading, "${t}" holds ${n} rows and the backup had ${counts[t]}.`);
    }
  });
  return { manifest, counts, digests };
}

// -------------------------------------------------------------------------------------------------------------------------- wipe

/**
 * Remove every table, trigger and function the program made, so the migrations can build the database again from nothing (a restore starts here).
 * PostgreSQL: the schema is dropped and made again. MySQL/MariaDB: every table is dropped (their triggers go with them). SQLite is a file: replace the file.
 */
export async function wipeDatabase(db: Database): Promise<void> {
  if (db.engine === 'sqlite') throw new Error('A SQLite database is wiped by replacing its file.');
  if (db.engine === 'postgres') {
    await db.script('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    return;
  }
  const tables = (
    await db.all<{ n: string }>(
      "SELECT table_name AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'",
    )
  ).map((r) => r.n);
  if (tables.length === 0) return;
  await db.script(`SET FOREIGN_KEY_CHECKS = 0; ${tables.map((t) => `DROP TABLE "${t}";`).join(' ')} SET FOREIGN_KEY_CHECKS = 1;`);
}

// ---------------------------------------------------------------------------------------------------------------------- validate

/**
 * Read a whole dump without a database and check it is complete and whole: the manifest, every table it names opened and closed, and each table's
 * footer equal to what its rows add up to. This is what "verify the backup" means for a logical backup.
 */
export async function validateDump(lines: AsyncIterable<string>): Promise<DumpReport> {
  let manifest: DumpManifest | null = null;
  const counts: Record<string, number> = {};
  const digests: Record<string, string> = {};
  let open: { table: string; digest: Digest } | null = null;
  for await (const line of lines) {
    if (line.trim() === '') continue;
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line) as Record<string, unknown>;
    } catch {
      throw new DumpError('DUMP_INVALID', 'The backup holds a line that is not readable.');
    }
    if (manifest === null) {
      if (m.format !== DUMP_FORMAT || !Array.isArray(m.tables))
        throw new DumpError('DUMP_INVALID', 'This is not a backup this program can read.');
      manifest = m as unknown as DumpManifest;
    } else if (typeof m.table === 'string') {
      if (open) throw new DumpError('DUMP_INVALID', 'The backup is out of order.');
      open = { table: m.table, digest: new Digest() };
    } else if (Array.isArray(m.rows)) {
      if (!open) throw new DumpError('DUMP_INVALID', 'The backup is out of order.');
      for (const row of m.rows as Cell[][]) open.digest.add(row);
    } else if (typeof m.end === 'string') {
      if (!open || open.table !== m.end || m.count !== open.digest.count || m.digest !== open.digest.hex)
        throw new DumpError(
          'DUMP_COUNT_MISMATCH',
          `The table "${m.end}" of the backup does not match what its own footer says: the backup is damaged.`,
        );
      counts[open.table] = open.digest.count;
      digests[open.table] = open.digest.hex;
      open = null;
    } else throw new DumpError('DUMP_INVALID', 'The backup holds something this program does not know.');
  }
  if (manifest === null) throw new DumpError('DUMP_INVALID', 'This is not a backup this program can read.');
  if (open) throw new DumpError('DUMP_TRUNCATED', `The backup ends in the middle of the table "${open.table}".`);
  for (const t of manifest.tables) if (!(t in counts)) throw new DumpError('DUMP_TRUNCATED', `The backup ends before the table "${t}".`);
  return { manifest, counts, digests };
}
