/**
 * The database seam (docs/11-multi-branch.md §4, docs/25-database-engines.md). Business code talks to this interface, never to a
 * database library, so a program runs on SQLite, PostgreSQL or MySQL/MariaDB by configuration and the sales code does not change.
 *
 * Rules for code written against it (they hold on EVERY engine):
 * - Parameters use `?`. The PostgreSQL driver rewrites them to `$1, $2, ...`.
 * - Get a new row's id with `... RETURNING id` (`one`), never `lastInsertRowid`. (One column, on an INSERT: MySQL 8 has no other form.)
 * - Upsert with `ON CONFLICT (cols) DO UPDATE SET x = excluded.x` or `DO NOTHING`, never `INSERT OR ...` and never with a WHERE.
 *   Change a number with `UPDATE t SET x = x + ?`, never read-then-write.
 * - An identifier that is a reserved word on some engine (`key`, `rank`) is written in double quotes ("key"); MySQL runs in ANSI_QUOTES mode.
 * - In `UPDATE t SET a = ..., b = ...` an assignment that READS a column goes BEFORE the one that changes it: MySQL gives a later assignment the
 *   NEW value of an earlier one, SQLite and PostgreSQL the old one.
 * - Timestamps are written by the application as ISO-8601 UTC text. Booleans are 0/1. Money, quantities and minutes are integers.
 * - Inside `tx()` only `await` calls on the transaction itself. Hashing, file or network work happens BEFORE `tx()`.
 *   (The SQLite driver enforces this: a transaction that waits on the event loop is rolled back with TX_YIELDED.)
 */
export type Param = string | number | bigint | null | Uint8Array;

export type RunResult = { changes: number };

/** Something you can run statements on: the database itself, or one open transaction. */
export interface Queryable {
  /** The first row, or undefined. */
  one<T = Record<string, unknown>>(sql: string, params?: Param[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, params?: Param[]): Promise<T[]>;
  run(sql: string, params?: Param[]): Promise<RunResult>;
  /**
   * Run a SCRIPT: several statements in one text, no parameters (the migrations, triggers included). On SQLite and PostgreSQL it joins the open
   * transaction; MySQL cannot roll a DDL statement back, so there it runs on its own connection and the caller must not count on atomicity.
   */
  script(sql: string): Promise<void>;
}

export type Engine = 'sqlite' | 'postgres' | 'mysql';

export interface Database extends Queryable {
  readonly engine: Engine;
  /**
   * Run `fn` as one all-or-nothing transaction. Transactions never overlap inside one program, on any engine (an in-process lock), because the
   * code was written for a single writer. Rolls back if `fn` throws. Calling `tx` inside a transaction joins it.
   */
  tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  /**
   * Run `fn` on a read-only view of ONE moment of the database, without taking the writers' turn (a backup reads for minutes while the tills keep selling).
   * The engine's own snapshot: SQLite a second read connection inside a read transaction, PostgreSQL REPEATABLE READ, MySQL/MariaDB a consistent snapshot.
   * Optional: a driver without it is read on the database itself.
   */
  snapshot?<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Close the connection(s). The server drivers wait for statements in flight. */
  close?(): Promise<void>;
}

/** Raised (after a rollback) when a transaction waited on something slow. Move that work before `tx()`. */
export class TransactionYieldedError extends Error {
  readonly code = 'TX_YIELDED';
  constructor() {
    super(
      'A database transaction waited on the event loop (hashing, I/O, a timer). Do that work before db.tx() and keep the transaction to database calls.',
    );
  }
}

/**
 * Did this error come from a UNIQUE or PRIMARY KEY rule? The same question on every engine
 * (SQLite `SQLITE_CONSTRAINT_UNIQUE` / `_PRIMARYKEY`, PostgreSQL `23505`, MySQL `ER_DUP_ENTRY`).
 */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  return (
    e.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    e.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    e.code === '23505' ||
    e.code === 'ER_DUP_ENTRY' ||
    e.errno === 1062
  );
}

/** A rule that blocks the write: a CHECK, a foreign key, NOT NULL or one of the append-only triggers. */
export function isConstraintViolation(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  const code = String(e.code ?? '');
  return (
    code.startsWith('SQLITE_CONSTRAINT') ||
    /^23\d{3}$/.test(code) || // PostgreSQL integrity classes
    code === 'P0001' || // a trigger's RAISE in PostgreSQL
    code.startsWith('ER_') // MySQL: dup, FK, check, SIGNAL from a trigger
  );
}
