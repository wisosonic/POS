/**
 * The few rewrites a driver makes so the program's ONE portable SQL runs on every engine (docs/25-database-engines.md §2).
 * Pure functions on text: no database needed to test them.
 */

/** Walk the SQL and call `onPlain` for the text outside quotes; quoted text ('..', "..", `..`) and comments are kept as they are. */
function mapOutsideQuotes(sql: string, onPlain: (chunk: string) => string): string {
  let out = '';
  let plain = '';
  let i = 0;
  const flush = () => {
    out += onPlain(plain);
    plain = '';
  };
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === '`') {
      flush();
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === c) {
          if (sql[j + 1] === c)
            j += 2; // a doubled quote is a quote inside the text
          else break;
        } else j += 1;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === '-' && sql[i + 1] === '-') {
      flush();
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      out += sql.slice(i, stop);
      i = stop;
    } else {
      plain += c;
      i += 1;
    }
  }
  flush();
  return out;
}

/** `?` placeholders to PostgreSQL's `$1, $2, ...` (a `?` inside a string or an identifier is left alone). */
export function toPostgres(sql: string): string {
  let n = 0;
  return mapOutsideQuotes(sql, (chunk) => chunk.replace(/\?/g, () => `$${++n}`));
}

/** How many `?` placeholders a statement has (outside quotes). */
export function countPlaceholders(sql: string): number {
  let n = 0;
  mapOutsideQuotes(sql, (chunk) => {
    n += (chunk.match(/\?/g) ?? []).length;
    return chunk;
  });
  return n;
}

/** Put each value in place of its `?` (outside quotes), escaped by `escape`. For a driver that sends the finished text, so a `?` inside a text literal is never mistaken for a placeholder. */
export function bindValues(sql: string, params: unknown[], escape: (value: unknown) => string): string {
  let n = 0;
  const out = mapOutsideQuotes(sql, (chunk) =>
    chunk.replace(/\?/g, () => {
      if (n >= params.length) throw new Error('A statement has more ? placeholders than values');
      return escape(params[n++]);
    }),
  );
  if (n !== params.length) throw new Error(`A statement has ${n} ? placeholders but ${params.length} values`);
  return out;
}

export class UnsupportedSqlError extends Error {
  readonly code = 'SQL_NOT_PORTABLE';
  constructor(detail: string) {
    super(`This statement is outside the portable SQL the drivers support: ${detail}`);
  }
}

/**
 * MySQL 8 has no `RETURNING` and no `ON CONFLICT`. Both are rewritten for it:
 * - `INSERT ... RETURNING id` is run as the insert and answered with the insert id (`returning` says which column to fill in).
 * - `ON CONFLICT (cols) DO UPDATE SET a = excluded.a` becomes `ON DUPLICATE KEY UPDATE a = VALUES(a)`;
 *   `DO NOTHING` becomes an update of the first inserted column to itself. A conflict clause with a WHERE cannot be said in MySQL: refused.
 * `keepReturning` is true on MariaDB, which understands `INSERT ... RETURNING` itself.
 */
export function toMysql(sql: string, keepReturning: boolean): { sql: string; returning: string | null } {
  let text = sql.trim().replace(/;$/, '');
  let returning: string | null = null;

  const ret = /\s+RETURNING\s+(.+)$/is.exec(text);
  if (ret && !keepReturning) {
    const cols = ret[1]!.split(',').map((c) => c.trim());
    if (!/^insert\b/i.test(text) || cols.length !== 1 || !/^"?[A-Za-z_][A-Za-z0-9_]*"?$/.test(cols[0]!))
      throw new UnsupportedSqlError('RETURNING on MySQL works only as `INSERT ... RETURNING <one column>`');
    returning = cols[0]!.replace(/"/g, '');
    text = text.slice(0, ret.index);
  }

  const conflict = /\s+ON\s+CONFLICT\b/i.exec(text);
  if (conflict) {
    const head = text.slice(0, conflict.index);
    const tail = text.slice(conflict.index + conflict[0].length).trim();
    const target = /^\(([^)]*)\)\s*(.*)$/is.exec(tail);
    let rest = (target ? target[2]! : tail).trim();
    // `WHERE col IS NOT NULL` names a partial unique index. MySQL has none, but a plain unique index lets any number of NULLs through, which is
    // the same rule: the MySQL schema makes those indexes plain, so the clause can go. Any other WHERE has no MySQL form.
    const partial = /^WHERE\s+"?\w+"?\s+IS\s+NOT\s+NULL\s+(DO\b.*)$/is.exec(rest);
    if (partial) rest = partial[1]!;
    if (/^WHERE\b/i.test(rest)) throw new UnsupportedSqlError('ON CONFLICT with a WHERE other than "col IS NOT NULL" has no MySQL form');
    if (/^DO\s+NOTHING$/i.test(rest)) {
      const cols = /^insert\s+into\s+\S+\s*\(([^)]*)\)/i.exec(head);
      if (!cols) throw new UnsupportedSqlError('ON CONFLICT DO NOTHING needs an INSERT with a column list');
      const first = cols[1]!.split(',')[0]!.trim();
      text = `${head} ON DUPLICATE KEY UPDATE ${first} = ${first}`;
    } else {
      const upd = /^DO\s+UPDATE\s+SET\s+(.+)$/is.exec(rest);
      if (!upd) throw new UnsupportedSqlError('ON CONFLICT must be DO NOTHING or DO UPDATE SET ...');
      if (/\bWHERE\b/i.test(upd[1]!)) throw new UnsupportedSqlError('ON CONFLICT DO UPDATE ... WHERE has no MySQL form');
      const set = mapOutsideQuotes(upd[1]!, (chunk) => chunk.replace(/\bexcluded\.("?[A-Za-z_][A-Za-z0-9_]*"?)/gi, 'VALUES($1)'));
      text = `${head} ON DUPLICATE KEY UPDATE ${set}`;
    }
  }
  return { sql: text, returning };
}
