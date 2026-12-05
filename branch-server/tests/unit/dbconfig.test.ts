import { describe, expect, it } from 'vitest';
import { DbConfigError, describeDb, loadDbConfig } from '@pos/core/dbconfig';
import { bindValues, countPlaceholders, toMysql, toPostgres, UnsupportedSqlError } from '@pos/core/sql';

// Choosing the database (docs/25-database-engines.md §1 and §2).
const file = './data/pos.db';
const server = { DB_HOST: 'db.example.test', DB_USER: 'pos', DB_PASSWORD: 'p@ss word!', DB_NAME: 'pos_main' };

describe('the database settings', () => {
  it('nothing set is SQLite in the program’s own file, exactly as before', () => {
    expect(loadDbConfig({}, file)).toEqual({ engine: 'sqlite', file });
    expect(loadDbConfig({ DB_ENGINE: 'SQLite', DB_FILE: ' D:/data/x.db ' }, file)).toEqual({ engine: 'sqlite', file: 'D:/data/x.db' });
  });

  it('PostgreSQL and MySQL take host, user, password and database name, with the usual ports', () => {
    expect(loadDbConfig({ DB_ENGINE: 'postgres', ...server }, file)).toEqual({
      engine: 'postgres',
      host: 'db.example.test',
      port: 5432,
      user: 'pos',
      password: 'p@ss word!',
      database: 'pos_main',
      ssl: false,
    });
    expect(loadDbConfig({ DB_ENGINE: 'mysql', DB_PORT: '3307', DB_SSL: 'true', ...server }, file)).toMatchObject({
      engine: 'mysql',
      port: 3307,
      ssl: 'verify',
    });
    expect(loadDbConfig({ DB_ENGINE: 'mysql', DB_SSL: 'no-verify', ...server }, file)).toMatchObject({ ssl: 'no-verify' });
    expect(loadDbConfig({ DB_ENGINE: 'mariadb', ...server }, file)).toMatchObject({ engine: 'mysql', port: 3306 }); // MariaDB is chosen as mysql
    expect(loadDbConfig({ DB_ENGINE: 'postgresql', ...server }, file).engine).toBe('postgres');
  });

  it('a missing or wrong setting stops the program with a message that names it', () => {
    const msg = (env: Record<string, string>) => {
      try {
        loadDbConfig(env, file);
      } catch (e) {
        expect(e).toBeInstanceOf(DbConfigError);
        return (e as Error).message;
      }
      return '';
    };
    expect(msg({ DB_ENGINE: 'oracle' })).toContain('DB_ENGINE');
    expect(msg({ DB_ENGINE: 'postgres', DB_USER: 'u', DB_NAME: 'd' })).toContain('DB_HOST');
    expect(msg({ DB_ENGINE: 'postgres', DB_HOST: 'h', DB_NAME: 'd' })).toContain('DB_USER');
    expect(msg({ DB_ENGINE: 'mysql', DB_HOST: 'h', DB_USER: 'u' })).toContain('DB_NAME');
    expect(msg({ DB_ENGINE: 'mysql', ...server, DB_PORT: '99999' })).toContain('DB_PORT');
    expect(msg({ DB_ENGINE: 'mysql', ...server, DB_PORT: 'abc' })).toContain('DB_PORT');
    expect(msg({ DB_ENGINE: 'mysql', ...server, DB_SSL: 'maybe' })).toContain('DB_SSL');
    expect(msg({ DB_ENGINE: 'mysql', ...server, DB_NAME: 'bad name; DROP' })).toContain('DB_NAME');
    expect(msg({ DB_ENGINE: 'mysql', ...server, DB_FILE: 'x.db' })).toContain('DB_FILE');
    expect(msg({ DB_HOST: 'h' })).toContain('DB_HOST'); // credentials given but the engine left on sqlite: a mistake, not silently ignored
  });

  it('the password is never in an error or in the line that describes the settings', () => {
    const config = loadDbConfig({ DB_ENGINE: 'postgres', ...server }, file);
    expect(describeDb(config)).toBe('PostgreSQL pos@db.example.test:5432/pos_main');
    expect(describeDb(config)).not.toContain('p@ss');
    for (const env of [
      { DB_ENGINE: 'oracle', ...server },
      { DB_ENGINE: 'mysql', ...server, DB_PORT: 'x' },
      { DB_ENGINE: 'mysql', ...server, DB_FILE: 'f' },
    ]) {
      try {
        loadDbConfig(env, file);
      } catch (e) {
        expect((e as Error).message).not.toContain('p@ss');
      }
    }
    expect(describeDb({ engine: 'sqlite', file })).toBe(`SQLite file ${file}`);
  });
});

describe('the rewrites that keep one SQL for every engine', () => {
  it('PostgreSQL: ? becomes $n, except inside text and identifiers', () => {
    expect(toPostgres('SELECT * FROM t WHERE a = ? AND b = ?')).toBe('SELECT * FROM t WHERE a = $1 AND b = $2');
    expect(toPostgres(`SELECT 'what?' AS q, "odd?name" FROM t WHERE a = ? -- really?\n AND b = ?`)).toBe(
      `SELECT 'what?' AS q, "odd?name" FROM t WHERE a = $1 -- really?\n AND b = $2`,
    );
    expect(toPostgres(`SELECT 'it''s ?' WHERE x = ?`)).toBe(`SELECT 'it''s ?' WHERE x = $1`);
    expect(countPlaceholders(`SELECT '?' || ?`)).toBe(1);
  });

  it('MySQL: values are bound outside text, and a mismatch is an error', () => {
    const q = (v: unknown) => (typeof v === 'number' ? String(v) : `'${String(v)}'`);
    expect(bindValues(`SELECT 'a?b', ? , ?`, [1, 'x'], q)).toBe(`SELECT 'a?b', 1 , 'x'`);
    expect(() => bindValues('SELECT ?', [], q)).toThrow(/more \? placeholders/);
    expect(() => bindValues('SELECT 1', [1], q)).toThrow(/0 \? placeholders/);
  });

  it('MySQL: INSERT ... RETURNING id is run as the insert; MariaDB keeps it', () => {
    expect(toMysql('INSERT INTO t (a) VALUES (?) RETURNING id', false)).toEqual({ sql: 'INSERT INTO t (a) VALUES (?)', returning: 'id' });
    expect(toMysql('INSERT INTO t (a) VALUES (?) RETURNING id', true)).toEqual({
      sql: 'INSERT INTO t (a) VALUES (?) RETURNING id',
      returning: null,
    });
    expect(() => toMysql('UPDATE t SET a = 1 RETURNING id', false)).toThrow(UnsupportedSqlError);
    expect(() => toMysql('INSERT INTO t (a) VALUES (1) RETURNING id, a', false)).toThrow(UnsupportedSqlError);
  });

  it('MySQL: ON CONFLICT becomes ON DUPLICATE KEY UPDATE, and a form it cannot say is refused', () => {
    expect(
      toMysql('INSERT INTO s (p, w, q) VALUES (?, ?, ?) ON CONFLICT (p, w) DO UPDATE SET q = s.q + excluded.q, u = excluded.u', false).sql,
    ).toBe('INSERT INTO s (p, w, q) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE q = s.q + VALUES(q), u = VALUES(u)');
    expect(toMysql('INSERT INTO s (p, w) VALUES (?, ?) ON CONFLICT DO NOTHING', false).sql).toBe(
      'INSERT INTO s (p, w) VALUES (?, ?) ON DUPLICATE KEY UPDATE p = p',
    );
    // a partial unique index "WHERE col IS NOT NULL" is a plain unique index in the MySQL schema: the WHERE goes
    expect(toMysql('INSERT INTO s (p, h) VALUES (?, ?) ON CONFLICT (h) WHERE h IS NOT NULL DO UPDATE SET p = excluded.p', false).sql).toBe(
      'INSERT INTO s (p, h) VALUES (?, ?) ON DUPLICATE KEY UPDATE p = VALUES(p)',
    );
    expect(toMysql('INSERT INTO s (p, h) VALUES (?, ?) ON CONFLICT WHERE h IS NOT NULL DO NOTHING', false).sql).toBe(
      'INSERT INTO s (p, h) VALUES (?, ?) ON DUPLICATE KEY UPDATE p = p',
    );
    expect(() => toMysql('INSERT INTO s (p) VALUES (?) ON CONFLICT (p) WHERE p > 3 DO UPDATE SET p = excluded.p', false)).toThrow(
      UnsupportedSqlError,
    );
    expect(() => toMysql('INSERT INTO s (p) VALUES (?) ON CONFLICT (p) DO UPDATE SET p = excluded.p WHERE s.p < 3', false)).toThrow(
      UnsupportedSqlError,
    );
  });
});
