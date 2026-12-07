import pg from 'pg';
import { Mutex } from './mutex';
import type { Database, Param, Queryable, RunResult } from './adapter';
import type { ServerConfig } from './dbconfig';
import { toPostgres } from './sql';
import { AsyncLocalStorage } from 'node:async_hooks';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** bigint and numeric come back as text from `pg`; the program's money and counts are plain numbers (a value that would lose precision is an error, not a silent rounding). */
const types = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === 20) {
      return (v: string) => {
        const n = BigInt(v);
        if (n > MAX_SAFE || n < -MAX_SAFE) throw new Error('A bigint column holds a number too large for JavaScript');
        return Number(n);
      };
    }
    if (oid === 1700) return (v: string) => Number(v); // numeric: a SUM or AVG of integers
    return pg.types.getTypeParser(oid, format as 'text');
  },
};

type Runner = { query: (text: string, values?: unknown[]) => Promise<pg.QueryResult> };

const toValues = (params: Param[]): unknown[] => params.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : p));

function statements(runner: Runner): Queryable {
  const exec = (sql: string, params: Param[] = []) => runner.query(toPostgres(sql), toValues(params));
  return {
    async one<T>(sql: string, params?: Param[]) {
      return (await exec(sql, params)).rows[0] as T | undefined;
    },
    async all<T>(sql: string, params?: Param[]) {
      return (await exec(sql, params)).rows as T[];
    },
    async run(sql: string, params?: Param[]): Promise<RunResult> {
      return { changes: (await exec(sql, params)).rowCount ?? 0 };
    },
    async script(sql: string) {
      await runner.query(sql); // no values: the simple protocol, several statements allowed
    },
  };
}

/** What a connection failure says: where it tried and why, never the password (docs/25 §1). */
export function connectError(config: ServerConfig, err: unknown): Error {
  const e = err as { code?: string; message?: string };
  const why =
    e.code === '28P01' || e.code === '28000'
      ? 'the user name or password was refused'
      : (e.code ?? (e.message ?? 'unknown').split('\n')[0]);
  return Object.assign(
    new Error(`Could not use the PostgreSQL database ${config.database} at ${config.host}:${config.port} as ${config.user}: ${why}`),
    {
      code: 'DB_CONNECT_FAILED',
    },
  );
}

/** PostgreSQL through a pool. A transaction takes one connection for its whole length; one transaction at a time per program (docs/25 §2). */
export async function createPostgresDatabase(config: ServerConfig): Promise<Database> {
  const pool = new pg.Pool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    ssl: config.ssl ? { rejectUnauthorized: config.ssl === 'verify' } : false,
    max: 8,
    connectionTimeoutMillis: 10_000,
    types,
  });
  pool.on('error', () => undefined); // an idle connection that drops is replaced by the pool; it must not crash the program
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    await pool.end().catch(() => undefined);
    throw connectError(config, err);
  }

  let closed = false;
  const mutex = new Mutex();
  const direct = statements(pool);
  // Per database, not shared: two databases in one process (HQ and a branch in a test) must never join each other's transaction.
  const txStore = new AsyncLocalStorage<Queryable>();
  const current = (): Queryable | undefined => txStore.getStore();

  return {
    engine: 'postgres',
    // A read of one moment without the writers' turn: its own connection in a REPEATABLE READ, read-only transaction.
    async snapshot<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await fn(statements(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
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
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const q = statements(client);
          const result = await txStore.run(q, () => fn(q));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      await pool.end();
    },
  };
}
