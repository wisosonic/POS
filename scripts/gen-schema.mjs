#!/usr/bin/env node
// Makes the BASELINE migration of another engine from a project's SQLite migrations (docs/25-database-engines.md §2, §3, §5).
//
//   node scripts/gen-schema.mjs <branch-server|cloud-hq|marketplace> <postgres|mysql>
//
// It applies every SQLite migration to an in-memory database, reads the finished schema (tables, indexes, triggers) and the rows the migrations
// leave behind, and writes `src/db/migrations/<engine>/<last number>_baseline.sql`: one file that builds the same database on that engine.
// It is a ONE-TIME tool for the baseline: a migration written after it is written by hand for each engine (the schema test fails until it is).
// The translation is mechanical on purpose (no guessing): a construct it does not know makes it stop.
//
// What differs by engine:
//   postgres  identity columns, plpgsql trigger functions, a case-insensitive unique index on lower(name), partial indexes kept.
//   mysql     (MySQL 8 and MariaDB 10.6+) AUTO_INCREMENT; TEXT that is indexed becomes VARCHAR (the rest LONGTEXT); foreign keys written as
//             table constraints (an inline REFERENCES is ignored by MySQL); CHECKs hoisted to table level; partial indexes become plain unique
//             indexes (NULLs never clash, the same rule); case-insensitive names use a case-insensitive column collation; SIGNAL for triggers;
//             utf8mb4_bin (byte order and case, like SQLite's default) as the table collation.
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [project, engine] = process.argv.slice(2);
if (!['branch-server', 'cloud-hq', 'marketplace'].includes(project) || !['postgres', 'mysql'].includes(engine))
  throw new Error('usage: node scripts/gen-schema.mjs <branch-server|cloud-hq|marketplace> <postgres|mysql>');
const PG = engine === 'postgres';
const Database = createRequire(join(root, project, 'package.json'))('better-sqlite3');

const dir = join(root, project, 'src', 'db', 'migrations');
const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
const db = new Database(':memory:');
for (const f of files) db.exec(readFileSync(join(dir, f), 'utf8'));
const last = files.at(-1).slice(0, 4);

// The programs write their own clock; a column that used SQLite's strftime keeps the same text shape ("2026-12-05T16:29:51.866Z").
const NOW_DEFAULT = PG
  ? `(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`
  : `(CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z'))`;
const MYSQL_RESERVED_COLUMNS = new Set(['key', 'rank']); // a column called a reserved word: quoted in the DDL (the program quotes it too)
const fail = (what, text) => {
  throw new Error(`gen-schema: ${what}\n${text}`);
};

/** MySQL: a column that is called a reserved word is double-quoted wherever the table's own text mentions it (outside string literals). */
function quoteReserved(text, table) {
  if (PG) return text;
  const cols = new Set(db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((c) => c.name));
  return text.replace(/'(?:[^']|'')*'|"[^"]*"|\b[A-Za-z_]\w*\b/g, (t) => (MYSQL_RESERVED_COLUMNS.has(t) && cols.has(t) ? `"${t}"` : t));
}

/** Split `a, b(c, d), 'e,f'` on the commas that are not inside brackets or quotes. */
function splitTop(body) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (const c of body) {
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === '(') {
      depth++;
      cur += c;
    } else if (c === ')') {
      depth--;
      cur += c;
    } else if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Take every `CHECK (...)` (balanced brackets) out of a column definition; return what is left and the checks. */
function extractChecks(def) {
  const checks = [];
  let rest = def;
  for (;;) {
    const m = /\bCHECK\s*\(/i.exec(rest);
    if (!m) break;
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < rest.length && depth > 0) {
      if (rest[i] === '(') depth++;
      else if (rest[i] === ')') depth--;
      i++;
    }
    checks.push(rest.slice(m.index, i).replace(/\s+/g, ' '));
    rest = rest.slice(0, m.index) + rest.slice(i);
  }
  return { rest: rest.replace(/\s+/g, ' ').trim(), checks };
}

/** An SQLite condition as one of this engine: `x IS y` means "same, NULLs included". */
function condition(text) {
  if (PG)
    return text
      .replace(/\bIS NOT\b(?!\s+NULL\b)/gi, 'IS DISTINCT FROM')
      .replace(/\bIS\b(?!\s+(NOT\s+)?(NULL|DISTINCT|TRUE|FALSE)\b)/gi, 'IS NOT DISTINCT FROM');
  const operand = String.raw`([A-Za-z_][\w.]*|'[^']*'|\d+)`;
  return text
    .replace(new RegExp(String.raw`([A-Za-z_][\w.]*)\s+IS\s+NOT\s+(?!NULL\b)${operand}`, 'gi'), 'NOT ($1 <=> $2)')
    .replace(new RegExp(String.raw`([A-Za-z_][\w.]*)\s+IS\s+(?!NOT\b|NULL\b|TRUE\b|FALSE\b)${operand}`, 'gi'), '($1 <=> $2)')
    .replace(/\blength\(/gi, 'CHAR_LENGTH(');
}

/** A comment `-- ...` runs to the end of its line; the text is flattened to one line below, so it has to go first. */
function stripComments(sql) {
  let out = '';
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      out += c;
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
      out += c;
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += '\n';
    } else out += c;
  }
  return out;
}

const master = db
  .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid")
  .all()
  .map((r) => ({ ...r, sql: stripComments(r.sql) }));
const isFts = (n) => n === 'products_fts' || n.startsWith('products_fts_');
const tables = master.filter((r) => r.type === 'table' && !isFts(r.name));
const indexes = master.filter((r) => r.type === 'index' && !isFts(r.tbl_name));
const triggers = master.filter((r) => r.type === 'trigger' && !/^products_fts_/.test(r.name));

// ---- MySQL: which text columns are indexed (they become VARCHAR, the others LONGTEXT) and how long they may be --------------------------------------
const indexedText = new Map(); // "table.column" -> the most columns any index holding it has
const foreignKeys = new Map(); // table -> [{ from, table, to, on_update, on_delete }]
for (const t of tables) {
  const bump = (col, k) => indexedText.set(`${t.name}.${col}`, Math.max(indexedText.get(`${t.name}.${col}`) ?? 0, k));
  for (const ix of db.prepare(`SELECT name FROM pragma_index_list('${t.name}')`).all()) {
    const cols = db.prepare(`SELECT name FROM pragma_index_info('${ix.name}')`).all().map((c) => c.name);
    for (const c of cols) bump(c, cols.length);
  }
  const fks = db.prepare(`SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list('${t.name}') ORDER BY id, seq`).all();
  foreignKeys.set(t.name, fks);
  for (const fk of fks) bump(fk.from, 1);
}
// MySQL (and MariaDB) cannot index lower(col) (MariaDB has no functional indexes at all). A unique index on lower(name) becomes a plain index on a
// column with a case-insensitive collation: the same rule for the ASCII names these are.
const ciColumns = new Set();
for (const i of indexes) {
  const m = /\(\s*lower\((\w+)\)\s*\)/i.exec(i.sql);
  if (m) {
    ciColumns.add(`${i.tbl_name}.${m[1]}`);
    // SQLite lists an expression index with no column name: the column it holds is indexed all the same (so it is a VARCHAR here)
    if (!indexedText.has(`${i.tbl_name}.${m[1]}`)) indexedText.set(`${i.tbl_name}.${m[1]}`, 1);
  }
}
const varcharLength = (table, col) => Math.min(255, Math.floor(3000 / 4 / (indexedText.get(`${table}.${col}`) ?? 1)));

function column(def, table, extraIndexes, hoisted) {
  let d = def.replace(/\s+/g, ' ');
  const name = d.match(/^"?(\w+)"?/)[1];
  if (!PG) {
    // inline REFERENCES and CHECK leave the column definition (MySQL ignores the first and limits the second); the foreign keys come from pragma
    d = d.replace(/\s*\bREFERENCES\s+"?\w+"?\s*(\([^)]*\))?(\s+ON\s+(DELETE|UPDATE)\s+(CASCADE|SET NULL|SET DEFAULT|RESTRICT|NO ACTION))*/gi, '');
    const { rest, checks } = extractChecks(d);
    d = rest;
    hoisted.push(...checks.map(condition));
  }
  const isIdentity = /\bINTEGER PRIMARY KEY( AUTOINCREMENT)?\b/i.test(d);
  d = d.replace(/\bINTEGER PRIMARY KEY AUTOINCREMENT\b/i, PG ? 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY' : 'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY');
  d = d.replace(/\bINTEGER PRIMARY KEY\b/i, PG ? 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY' : 'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY');
  if (!PG && isIdentity && hoisted.some((c) => new RegExp(`\\b${name}\\s*=`).test(c)) && new RegExp(`\\bCHECK \\(${name} = `).test(hoisted.join(' '))) {
    d = d.replace(' AUTO_INCREMENT', ''); // MySQL refuses a CHECK on an AUTO_INCREMENT column; a one-row table gives its id itself
  }
  d = d.replace(/^("?\w+"?) INTEGER\b/i, '$1 BIGINT');
  d = d.replace(/^("?\w+"?) REAL\b/i, PG ? '$1 DOUBLE PRECISION' : '$1 DOUBLE');
  d = d.replace(/^("?\w+"?) BLOB\b/i, PG ? '$1 BYTEA' : '$1 LONGBLOB');
  if (!PG && /^"?\w+"? TEXT\b/i.test(d)) {
    const n = varcharLength(table, name);
    d = indexedText.has(`${table}.${name}`) ? d.replace(/^("?\w+"?) TEXT\b/i, `$1 VARCHAR(${n})`) : d.replace(/^("?\w+"?) TEXT\b/i, '$1 LONGTEXT');
    // a text column with a literal default: MySQL takes it only as an expression default on LONGTEXT
    if (/LONGTEXT/.test(d)) d = d.replace(/\bDEFAULT\s+('(?:[^']|'')*')/i, 'DEFAULT ($1)');
  }
  if (/COLLATE NOCASE/i.test(d)) {
    if (PG) {
      if (/\bUNIQUE\b/i.test(d)) {
        d = d.replace(/\s*\bUNIQUE\b/i, '');
        extraIndexes.push(`CREATE UNIQUE INDEX ux_${table}_${name}_lower ON ${table} (lower(${name}));`);
      }
      d = d.replace(/\s*COLLATE NOCASE/i, '');
    } else d = d.replace(/COLLATE NOCASE/i, 'COLLATE utf8mb4_general_ci'); // a name compared without case; the names are ASCII
  }
  d = d.replace(/DEFAULT \(strftime\('%Y-%m-%dT%H:%M:%fZ', 'now'\)\)/i, `DEFAULT ${NOW_DEFAULT}`);
  if (/strftime|datetime\(|julianday|GLOB|typeof|json_/i.test(d)) fail(`a SQLite-only construct in ${table}`, d);
  if (!PG && ciColumns.has(`${table}.${name}`) && !/COLLATE/i.test(d)) d = d.replace(/^("?\w+"?\s+VARCHAR\(\d+\))/i, '$1 COLLATE utf8mb4_general_ci');
  if (!PG && MYSQL_RESERVED_COLUMNS.has(name)) d = d.replace(new RegExp(`^"?${name}"?`), `"${name}"`);
  return `  ${condition(d)}`;
}

// create the tables a table points at first
const deps = new Map(tables.map((t) => [t.name, new Set([...t.sql.matchAll(/REFERENCES\s+"?(\w+)"?/gi)].map((m) => m[1]).filter((n) => n !== t.name))]));
const ordered = [];
const seen = new Set();
const visit = (n) => {
  if (seen.has(n)) return;
  seen.add(n);
  for (const d of deps.get(n) ?? []) if (deps.has(d)) visit(d);
  ordered.push(n);
};
for (const t of tables) visit(t.name);

const out = [];
out.push(`-- The ${PG ? 'PostgreSQL' : 'MySQL / MariaDB'} baseline: everything SQLite migrations 0001 to ${last} build, in one file (docs/25-database-engines.md).`);
out.push(`-- Made by scripts/gen-schema.mjs from the SQLite migrations; migrations after ${last} are written by hand for each engine.\n`);

const extra = [];
for (const name of ordered) {
  const t = tables.find((x) => x.name === name);
  const m = t.sql.match(/^CREATE TABLE\s+"?(\w+)"?\s*\(([\s\S]*)\)\s*(WITHOUT ROWID)?\s*;?\s*$/i);
  if (!m) fail(`cannot read the table ${name}`, t.sql);
  const hoisted = []; // MySQL: the CHECKs taken out of the column definitions
  const parts = [];
  for (const p of splitTop(m[2])) {
    if (/^(PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY|CONSTRAINT)\b/i.test(p)) {
      if (!PG && /\bFOREIGN KEY\b/i.test(p)) continue; // regenerated from the foreign-key list below
      let text = p.replace(/\s+/g, ' ');
      if (!PG) {
        const { rest, checks } = /^CHECK\b/i.test(text) ? { rest: '', checks: [text] } : extractChecks(text);
        if (checks.length && /^CHECK\b/i.test(text)) {
          hoisted.push(...checks.map(condition));
          continue;
        }
        text = rest;
      }
      parts.push(`  ${quoteReserved(condition(text), name)}`);
    } else parts.push(column(p, name, extra, hoisted));
  }
  if (!PG) {
    // a column that is really a one-row table's id (CHECK id = 1) must not be AUTO_INCREMENT: handled in column(); here only the extra constraints
    for (const c of hoisted) parts.push(`  ${quoteReserved(c, name)}`);
    for (const fk of foreignKeys.get(name) ?? []) {
      const action = (what, v) => (v && v !== 'NO ACTION' ? ` ON ${what} ${v}` : '');
      const to = fk.to ?? db.prepare(`SELECT name FROM pragma_table_info('${fk.table}') WHERE pk = 1`).get().name;
      parts.push(`  FOREIGN KEY (${MYSQL_RESERVED_COLUMNS.has(fk.from) ? `"${fk.from}"` : fk.from}) REFERENCES ${fk.table} (${to})${action('DELETE', fk.on_delete)}${action('UPDATE', fk.on_update)}`);
    }
  }
  out.push(`CREATE TABLE ${name} (\n${parts.join(',\n')}\n)${PG ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin'};\n`);
}
const mysqlTriggers = []; // what a partial index that MySQL cannot hold becomes
for (const i of indexes) {
  let sql = i.sql.replace(/\s+/g, ' ');
  if (/COLLATE/i.test(sql)) fail(`an index with a collation: ${i.name}`, sql);
  if (!PG) sql = quoteReserved(sql.replace(/\(\s*lower\((\w+)\)\s*\)/gi, '($1)'), i.tbl_name);
  if (!PG) {
    // a partial unique index on "col IS NOT NULL" is a plain unique index here (NULLs never clash); any other condition has no MySQL form
    const partial = /^(.*)\s+WHERE\s+"?\w+"?\s+IS\s+NOT\s+NULL$/i.exec(sql);
    const unique = /^CREATE UNIQUE INDEX (\w+) ON (\w+) \(([^)]*)\) WHERE (.+)$/i.exec(sql);
    if (partial) sql = partial[1];
    else if (unique) {
      // "at most one row per key where <condition>": two triggers say it (the program is the only writer and its transactions never overlap). The
      // error is MySQL's own duplicate-entry error (1062), so the program recognises it like any unique violation.
      const [, ixName, tbl, keysText, cond] = unique;
      const keys = keysText.split(',').map((k) => k.trim());
      const columns = new Set(db.prepare(`SELECT name FROM pragma_table_info('${tbl}')`).all().map((c) => c.name));
      // the condition for the NEW row: every column name outside a string literal gets the NEW. prefix
      const forNew = cond.replace(/'[^']*'|\b[A-Za-z_]\w*\b/g, (t) => (t.startsWith("'") || !columns.has(t) ? t : `NEW.${t}`));
      const q = (c) => (MYSQL_RESERVED_COLUMNS.has(c) ? `"${c}"` : c);
      const same = keys.map((k) => `${q(k)} = NEW.${q(k)}`).join(' AND ');
      for (const [event, other] of [['INSERT', ''], ['UPDATE', ' AND id <> NEW.id']])
        mysqlTriggers.push(
          `CREATE TRIGGER ${ixName}_${event.slice(0, 3).toLowerCase()} BEFORE ${event} ON ${tbl} FOR EACH ROW BEGIN IF ${forNew} AND EXISTS (SELECT 1 FROM ${tbl} WHERE ${same} AND (${cond})${other}) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ${ixName}'; END IF; END;`,
        );
      continue;
    } else if (!/^CREATE UNIQUE/i.test(sql) && /\sWHERE\s/i.test(sql)) {
      sql = sql.replace(/\s+WHERE\s+.*$/i, ''); // a partial index that only speeds a search up is a plain index here: the same answers
    } else if (/\sWHERE\s/i.test(sql)) fail(`a partial unique index MySQL cannot hold: ${i.name}`, sql);
  }
  out.push(`${sql};`);
}
out.push(...extra);
out.push(...mysqlTriggers);
out.push('');

// Triggers.
const stamp = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v); // a time the SQLite run just stamped
for (const t of triggers) {
  const s = t.sql.replace(/\s+/g, ' ').trim();
  const m = s.match(/^CREATE TRIGGER (\w+) (BEFORE|AFTER) (INSERT|UPDATE|DELETE)( OF [\w, ]+)? ON (\w+)(?: FOR EACH ROW)?(?: WHEN (.+?))? BEGIN (.+) END$/i);
  if (!m) fail(`cannot read the trigger ${t.name}`, s);
  const [, name, when, event, of, table, cond, body] = m;
  let c = cond;
  if (PG && name === 'stock_movements_no_delete') c = c.replace(/, 0\)/, ', FALSE)'); // PostgreSQL will not COALESCE a condition with a number
  const raise = body.match(/^SELECT RAISE\(ABORT, '([^']*)'\);$/i);
  let action;
  if (raise) action = PG ? `RAISE EXCEPTION '%', '${raise[1].replace(/'/g, "''")}';` : `SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '${raise[1].replace(/'/g, "''")}';`;
  else if (/^INSERT INTO sync_outbox \(tbl, pk, op\) VALUES \('\w+', (NEW|OLD)\.id, '[iud]'\);$/i.test(body)) action = body;
  else fail(`a trigger body this tool does not know: ${t.name}`, body);
  if (PG) {
    const returns = event.toUpperCase() === 'DELETE' ? 'OLD' : 'NEW';
    const fn = `fn_${name}`;
    out.push(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN ${c ? `IF ${condition(c)} THEN ${action} END IF;` : action} RETURN ${returns}; END $fn$;`);
    out.push(`CREATE TRIGGER ${name} ${when} ${event}${of ?? ''} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}();`);
  } else {
    // MySQL has no "UPDATE OF columns": the trigger fires on every update, and the listed columns are checked for a change (SQLite fires when a
    // column is merely named in the SET, MySQL when its value really changes: for a "cannot be changed" rule that is the same thing).
    let guard = c ? condition(c) : '';
    if (of) {
      const changed = of.replace(/^ OF /i, '').split(',').map((x) => `NOT (NEW.${x.trim()} <=> OLD.${x.trim()})`).join(' OR ');
      guard = guard ? `(${changed}) AND (${guard})` : changed;
    }
    out.push(`CREATE TRIGGER ${name} ${when} ${event} ON ${table} FOR EACH ROW BEGIN ${guard ? `IF ${guard} THEN ${action} END IF;` : action} END;`);
  }
}
out.push('');

// The rows the migrations leave behind (a branch and a till, the first counters, the sync book-keeping).
const lit = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
for (const t of tables) {
  for (const r of db.prepare(`SELECT * FROM ${t.name}`).all()) {
    const cols = Object.keys(r);
    out.push(`INSERT INTO ${t.name} (${cols.join(', ')}) VALUES (${cols.map((k) => (stamp(r[k]) ? NOW_DEFAULT : lit(r[k]))).join(', ')});`);
  }
}
if (PG) {
  // explicit ids were given above: the next generated id must come after them (MySQL does that by itself)
  for (const t of tables) {
    const idCol = db.prepare(`PRAGMA table_info(${t.name})`).all().find((c) => c.pk === 1 && /INTEGER/i.test(c.type));
    if (idCol && db.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get().n > 0)
      out.push(`SELECT setval(pg_get_serial_sequence('${t.name}', '${idCol.name}'), (SELECT COALESCE(MAX(${idCol.name}), 1) FROM ${t.name}));`);
  }
}

const target = join(root, project, 'src', 'db', 'migrations', engine);
mkdirSync(target, { recursive: true });
const file = join(target, `${last}_baseline.sql`);
writeFileSync(file, out.join('\n') + '\n');
console.log(`${engine}: ${tables.length} tables, ${indexes.length} indexes, ${triggers.length} triggers -> ${file}`);
