import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Database, Engine } from './adapter';
import { openDatabase, type Db } from './open';

/** The database holds migrations this software does not have: it was made by a NEWER version. Starting would run old code on a new schema. */
export class DatabaseNewerError extends Error {
  readonly code = 'DATABASE_NEWER_THAN_SOFTWARE';
  constructor(readonly unknown: string[]) {
    super(
      `This database was upgraded by a newer version of the software (it has ${unknown.length} migration(s) this version does not know, the latest is ${unknown[unknown.length - 1]}). ` +
        'Install the newer software again, or restore a backup made before that upgrade. The server was not started and nothing was changed.',
    );
  }
}

export type MigrateOptions = {
  /**
   * Before the FIRST pending migration is applied to a database that already has some, a consistent copy of it is written here
   * (`pre-upgrade-<time>-<last applied migration>.db`), so a bad upgrade can be undone by putting that file back (docs/07 §5).
   * A brand new database is never copied (nothing to lose). If the copy cannot be made, nothing is migrated.
   */
  upgradeCopyDir?: string;
  /** How many pre-upgrade copies to keep (default 5). */
  keepUpgradeCopies?: number;
  now?: Date;
};

const COPY_NAME = /^pre-upgrade-\d{8}-\d{6}-.+\.db$/;

/** One consistent copy of the open database (SQLite's VACUUM INTO: synchronous, never a half-written page), then the oldest are pruned. */
function writeUpgradeCopy(db: Db, dir: string, lastApplied: string, keep: number, now: Date): string {
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  let path = join(dir, `pre-upgrade-${stamp}-${lastApplied.replace(/\.sql$/, '')}.db`);
  for (let n = 2; existsSync(path); n++) path = join(dir, `pre-upgrade-${stamp}-${lastApplied.replace(/\.sql$/, '')}-${n}.db`);
  db.prepare('VACUUM INTO ?').run(path);
  const old = readdirSync(dir)
    .filter((f) => COPY_NAME.test(f))
    .sort()
    .slice(0, -keep);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return path;
}

/**
 * Apply any pending `NNNN_name.sql` files from `migrationsDir` in order, each in its own transaction.
 * Accepts a file path (opened and closed here) or an open connection. Safe to run repeatedly.
 * Returns the names of the migrations that were applied by this call.
 * The branch server and the HQ server each have their own folder of migrations and their own database.
 * Throws `DatabaseNewerError` (and changes nothing) when the database has migrations that are not in the folder.
 */
export function migrateFrom(migrationsDir: string, target: string | Db, options: MigrateOptions = {}): string[] {
  const owned = typeof target === 'string';
  const db = owned ? openDatabase(target) : target;
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )`);
    const done = new Set((db.prepare('SELECT name FROM schema_migrations').all() as { name: string }[]).map((r) => r.name));
    const files = readdirSync(migrationsDir)
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort();

    const known = new Set(files);
    const unknown = [...done].filter((n) => !known.has(n)).sort();
    if (unknown.length) throw new DatabaseNewerError(unknown);

    const pending = files.filter((f) => !done.has(f));
    if (pending.length && done.size > 0 && options.upgradeCopyDir) {
      const lastApplied = [...done].sort().pop()!;
      writeUpgradeCopy(db, options.upgradeCopyDir, lastApplied, options.keepUpgradeCopies ?? 5, options.now ?? new Date());
    }

    const applied: string[] = [];
    for (const file of pending) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      db.transaction(() => {
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(file);
      }).immediate();
      applied.push(file);
    }
    return applied;
  } finally {
    if (owned) db.close();
  }
}

export type MigrateDatabaseOptions = {
  /**
   * Called before the FIRST pending migration of a database that already has some (nothing is migrated if it throws): make the
   * copy that lets a bad upgrade be undone. SQLite writes a file (`VACUUM INTO`); the server engines rely on the database's own backup.
   */
  beforeUpgrade?: (lastApplied: string) => Promise<void>;
  now?: Date;
};

/**
 * The migrations folder for an engine: SQLite's files are the folder itself (the original ones); PostgreSQL's and MySQL's live in the
 * sub-folders `postgres/` and `mysql/` with the same numbers and names (docs/25 §2), so a test can compare what they build.
 */
export function migrationsDirFor(baseDir: string, engine: Engine): string {
  if (engine === 'sqlite') return baseDir;
  const dir = join(baseDir, engine);
  if (!existsSync(dir))
    throw new Error(`There are no ${engine} migrations in ${baseDir}: this program cannot run on ${engine} yet (docs/25-database-engines.md §3).`);
  return dir;
}

/**
 * `migrateFrom` for any engine, through the adapter: apply the pending `NNNN_name.sql` files of `dir` in order, each with its record in
 * `schema_migrations`. Same rules: safe to repeat, and a database made by NEWER software is refused (`DatabaseNewerError`) before anything changes.
 * Each migration is one transaction where the engine can roll DDL back (SQLite, PostgreSQL); MySQL commits DDL as it goes.
 */
export async function migrateDatabase(db: Database, dir: string, options: MigrateDatabaseOptions = {}): Promise<string[]> {
  await db.script(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(255) NOT NULL PRIMARY KEY, applied_at VARCHAR(40) NOT NULL)',
  );
  const done = new Set((await db.all<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();

  const known = new Set(files);
  const unknown = [...done].filter((n) => !known.has(n)).sort();
  if (unknown.length) throw new DatabaseNewerError(unknown);

  const pending = files.filter((f) => !done.has(f));
  if (pending.length && done.size > 0 && options.beforeUpgrade) await options.beforeUpgrade([...done].sort().pop()!);

  const applied: string[] = [];
  for (const file of pending) {
    const sql = readFileSync(join(dir, file), 'utf8');
    await db.tx(async (tx) => {
      await tx.script(sql);
      await tx.run('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', [file, (options.now ?? new Date()).toISOString()]);
    });
    applied.push(file);
  }
  return applied;
}
