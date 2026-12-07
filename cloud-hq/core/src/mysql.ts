import { AsyncLocalStorage } from 'node:async_hooks';
import mysql from 'mysql2/promise';
import { Mutex } from './mutex';
import type { Database, Param, Queryable, RunResult } from './adapter';
import type { ServerConfig } from './dbconfig';
import { bindValues, toMysql } from './sql';

/**
 * The session rules every connection runs with, so the program's one SQL means the same here:
 * ANSI_QUOTES ("name" is an identifier), PIPES_AS_CONCAT (|| joins text), strict values (an out-of-range number is an error, not a silent cut).
 */
const SESSION = [
  "SET SESSION sql_mode = 'ANSI_QUOTES,PIPES_AS_CONCAT,STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'",
  'SET SESSION transaction_isolation = "READ-COMMITTED"',
  "SET SESSION time_zone = '+00:00'",
].join('; ');

type Runner = {
  query: (sql: string) => Promise<[unknown, unknown]>;
};

const toValues = (params: Param[]): unknown[] => params.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : p));

/** What a connection failure says: where it tried and why, never the password (docs/25 §1). */
export function connectError(config: ServerConfig, err: unknown): Error {
  const e = err as { code?: string; message?: string };
  const why =
    e.code === 'ER_ACCESS_DENIED_ERROR'
      ? 'the user name or password was refused'
      : e.code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED'
        ? 'this server wants an encrypted connection to check the password: set DB_SSL=true (or no-verify for a self-signed certificate)'
        : (e.code ?? (e.message ?? 'unknown').split('\n')[0]);
  return Object.assign(
    new Error(`Could not use the MySQL/MariaDB database ${config.database} at ${config.host}:${config.port} as ${config.user}: ${why}`),
    {
      code: 'DB_CONNECT_FAILED',
    },
  );
}

function statements(runner: Runner, nativeReturning: boolean, script: (sql: string) => Promise<void>): Queryable {
  const exec = async (sql: string, params: Param[] = []) => {
    const t = toMysql(sql, nativeReturning);
    const [result] = await runner.query(bindValues(t.sql, toValues(params), (v) => mysql.escape(v as string | number | null)));
    return { result, returning: t.returning };
  };
  return {
    async one<T>(sql: string, params?: Param[]) {
      const { result, returning } = await exec(sql, params);
      if (returning) return { [returning]: (result as { insertId: number }).insertId } as T;
      return (result as T[])[0];
    },
    async all<T>(sql: string, params?: Param[]) {
      const { result, returning } = await exec(sql, params);
      if (returning) return [{ [returning]: (result as { insertId: number }).insertId }] as T[];
      return result as T[];
    },
    async run(sql: string, params?: Param[]): Promise<RunResult> {
      const { result } = await exec(sql, params);
      return { changes: (result as { affectedRows?: number }).affectedRows ?? 0 };
    },
    script,
  };
}

/**
 * MySQL 8 and MariaDB 10.6+ through a pool. One transaction at a time per program (docs/25 §2).
 * `FOUND_ROWS` makes `changes` the rows an UPDATE matched, as on the other engines (not only the ones whose value changed).
 */
export async function createMysqlDatabase(config: ServerConfig): Promise<Database> {
  const poolOptions = (extra: Partial<mysql.PoolOptions> = {}): mysql.PoolOptions => ({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    ssl: config.ssl ? { rejectUnauthorized: config.ssl === 'verify' } : undefined,
    connectionLimit: 8,
    connectTimeout: 10_000,
    charset: 'utf8mb4',
    decimalNumbers: true, // a SUM of integers is DECIMAL: give a number
    dateStrings: true,
    flags: ['+FOUND_ROWS'],
    multipleStatements: false,
    ...extra,
  });
  const pool = mysql.createPool(poolOptions());
  // Every new connection gets the session rules BEFORE the program's first statement uses it.
  const rawPool = pool.pool as unknown as {
    on: (e: string, f: (c: { query: (s: string, cb: (err: unknown) => void) => void }) => void) => void;
  };
  rawPool.on('connection', (conn) => {
    for (const stmt of SESSION.split('; ')) conn.query(stmt, () => undefined);
  });
  pool.on('error' as never, () => undefined);

  let nativeReturning = false;
  try {
    const conn = await pool.getConnection();
    try {
      await conn.query(SESSION.split('; ')[0]!);
      const [rows] = (await conn.query('SELECT VERSION() AS v')) as unknown as [{ v: string }[]];
      const version = rows[0]?.v ?? '';
      nativeReturning = /mariadb/i.test(version);
    } finally {
      conn.release();
    }
  } catch (err) {
    await pool.end().catch(() => undefined);
    throw connectError(config, err);
  }

  let closed = false;
  const mutex = new Mutex();
  // Scripts (migrations) hold several statements, which the ordinary pool refuses on purpose (no stacked statements for values that could be
  // hostile). They run on a pool of one connection of their own that allows it, made when first needed. MySQL commits DDL by itself, so a
  // script is not atomic here whatever transaction asked for it.
  let scriptPool: mysql.Pool | null = null;
  const script = async (sql: string) => {
    if (!scriptPool) {
      scriptPool = mysql.createPool(poolOptions({ multipleStatements: true, connectionLimit: 1 }));
      (
        scriptPool.pool as unknown as {
          on: (e: string, f: (c: { query: (s: string, cb: (err: unknown) => void) => void }) => void) => void;
        }
      ).on('connection', (conn) => {
        for (const stmt of SESSION.split('; ')) conn.query(stmt, () => undefined);
      });
    }
    await scriptPool.query(sql);
  };
  const direct = statements(pool as unknown as Runner, nativeReturning, script);
  const txStore = new AsyncLocalStorage<Queryable>();
  const current = (): Queryable | undefined => txStore.getStore();

  return {
    engine: 'mysql',
    // A read of one moment without the writers' turn: its own connection with a consistent snapshot (InnoDB, MySQL and MariaDB alike).
    async snapshot<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const conn = await pool.getConnection();
      try {
        await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
        const result = await fn(statements(conn as unknown as Runner, nativeReturning, script));
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback().catch(() => undefined);
        throw err;
      } finally {
        conn.release();
      }
    },
    one: (sql, params) => (current() ?? direct).one(sql, params),
    all: (sql, params) => (current() ?? direct).all(sql, params),
    run: (sql, params) => (current() ?? direct).run(sql, params),
    script: (sql) => (current() ?? direct).script(sql),
    async tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const joined = current();
      if (joined) return fn(joined);
      return mutex.run(async () => {
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const q = statements(conn as unknown as Runner, nativeReturning, script);
          const result = await txStore.run(q, () => fn(q));
          await conn.commit();
          return result;
        } catch (err) {
          await conn.rollback().catch(() => undefined);
          throw err;
        } finally {
          conn.release();
        }
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      await pool.end();
      if (scriptPool) await scriptPool.end();
    },
  };
}
