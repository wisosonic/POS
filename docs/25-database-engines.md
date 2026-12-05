# 25. Choosing the database: SQLite, PostgreSQL or MySQL/MariaDB

Decided 2026-12-05 by the owner. **Every program that keeps a database lets the person who installs it choose the engine and give the credentials, and the program's SQL does not depend on the choice.** This replaces "P8: move to PostgreSQL later" in `PLAN-MULTI-BRANCH.md` with something broader (three engines, chosen by configuration, in every project).

## 1. What is chosen, and where

Programs with a database: the branch server, HQ, the online shop (`marketplace/`), and, because the owner asked for all five, the till's own server (`till/agent`: the journal of the sale in doubt and the item copy) and the stress lab (its run results). The default everywhere stays **SQLite in a file**: nothing set = exactly as before.

A program reads these from its environment (the `service.env` file the installer already uses):

| Setting | Meaning |
|---|---|
| `DB_ENGINE` | `sqlite` (default), `postgres` or `mysql` (MySQL 8 and MariaDB 10.6+ are both `mysql`) |
| `DB_FILE` | sqlite only: the file (each program's own default stays: `./data/pos.db` and so on) |
| `DB_HOST`, `DB_PORT` | postgres, mysql: the server (port defaults 5432 and 3306) |
| `DB_USER`, `DB_PASSWORD`, `DB_NAME` | postgres, mysql: the credentials and the database (the database must exist; the program makes its own tables) |
| `DB_SSL` | `true` to require an encrypted connection (default false; a database on another machine should use it) |

The password is a secret (CLAUDE.md rule 21): it never reaches a log line, an error, an audit row or an answer, and `describeDb()` is the only way a configuration is printed (engine, host, port, name, user: never the password). A wrong or incomplete configuration stops the program at start with a plain message that names the setting. A first-run **screen** to pick and test the engine comes after the settings file works (owner's choice).

## 2. How the SQL stays the same

Business code talks to the `Database` interface (`core/src/adapter.ts`: `one`, `all`, `run`, `tx`) and writes ONE portable dialect, already the rule for converted modules. A driver changes only what the engine needs:

- **Placeholders:** code writes `?`; PostgreSQL gets `$1, $2, ...`.
- **Quoting:** code writes `"name"` for an identifier that is a reserved word somewhere (`key`, `rank`); MySQL runs with `ANSI_QUOTES` so that works, and with `PIPES_AS_CONCAT` so `||` concatenates.
- **New ids:** `INSERT ... RETURNING id`. PostgreSQL, SQLite and MariaDB do it natively; the MySQL 8 driver removes `RETURNING id` and answers with the insert id.
- **Upserts:** `INSERT ... ON CONFLICT (cols) DO UPDATE SET x = excluded.x` / `DO NOTHING`. SQLite and PostgreSQL run it as written; the MySQL driver rewrites it (`ON DUPLICATE KEY UPDATE x = VALUES(x)`; a conflict clause with a WHERE, which MySQL cannot express, is refused at the driver so it is found by the tests, never by a customer).
- **Numbers:** a count or an amount comes back as a JavaScript number on every engine (PostgreSQL's `bigint` text is converted); money and quantities are integers (`BIGINT`), nothing fractional.
- **Time:** the application writes ISO-8601 UTC text; no `now()` or `strftime` in code.
- **Transactions:** one at a time per program on every engine (an in-process lock; the `TX_YIELDED` check stays on SQLite, where the transaction shares the one thread). The code was written for a single writer (an idempotency check, a counter, a customer balance read then written), so a server database does NOT make two sales interleave. Reads outside a transaction use the connection pool. Anything fancier (row locks, `SERIALIZABLE`) is a later, tested step, not an accident.

What is NOT portable and is therefore per engine, behind interfaces: the **migrations** (the schema and above all the append-only triggers, which exist per dialect: SQLite `RAISE(ABORT)`, PostgreSQL plpgsql, MySQL `SIGNAL`), product search, and backup/restore (SQLite's online backup; `pg_dump` and `mysqldump` for the others). Each program keeps one migrations folder per engine (`migrations/sqlite`, `migrations/postgres`, `migrations/mysql`) with the same numbers and names, and a test compares the schemas they produce.

## 3. Stages

Each stage leaves everything working and is reported before the next starts.

1. **Foundation (built first).** `core/src/dbconfig.ts` (the settings above, validated, secret-safe); drivers for PostgreSQL (`pg`) and MySQL/MariaDB (`mysql2`) beside the SQLite one; `connectDatabase(config)`; local throwaway servers for testing (`npm run dev:databases`: PostgreSQL 17, MySQL 8.4 and MariaDB 10.6 downloaded into the git-ignored `.dev-data/dbservers`); one **conformance test** run against all three engines (placeholders, ids, upserts, numbers, transactions, rollback, the secret never in an error). Copied to every project's `core` (`check:copies`).
2. **Convert the legacy code** to the adapter: the branch server still has about 38 files and 190 statements on `better-sqlite3` directly (CLAUDE.md "Converted modules"), plus the migration runner, the reports worker and the backup code. Nothing else can run on another engine until they are.
3. **PostgreSQL schema:** `migrations/postgres` for the branch server and HQ, the append-only triggers, the whole test suite run on it.
4. **MySQL and MariaDB schema,** the same way.
5. **The online shop, the till's own server and the stress lab** (small schemas), the data move tool (`db:move`: copy a database from one engine to another and re-check every invariant), backups per engine, the installation manuals, the first-run screen.

## 4. Where it stands (2026-12-05)

**Stage 4 built (MySQL 8 and MariaDB for the branch server):** `branch-server/src/db/migrations/mysql/0035_baseline.sql`, made by `scripts/gen-schema.mjs <project> mysql` (the same script makes the PostgreSQL one): AUTO_INCREMENT keys; indexed TEXT became VARCHAR and the rest LONGTEXT; foreign keys written as table constraints (MySQL ignores an inline REFERENCES); CHECKs at table level; a partial unique index on `col IS NOT NULL` is a plain unique index (NULLs never clash); the two partial unique indexes with a condition (one Walk-In customer, one open register per till) are triggers that raise MySQL's own duplicate-entry error (1062); `UPDATE OF cols` triggers check the columns for a change; case-insensitive user names use a case-insensitive column collation; tables are utf8mb4_bin (byte order and case like SQLite). It builds on MySQL 8.4 and MariaDB 10.6 with the same file, `tests/db/schema-parity.test.ts` proves all three engines have the SQLite schema, and the integration suite runs with `npm run test:mysql` / `test:mariadb`. Differences found in the code and fixed: `UPDATE ... RETURNING` (the counters now use two statements), the LIKE escape character (`!`, not a backslash), the column called `key` (double-quoted), `ON CONFLICT ... WHERE col IS NOT NULL` (the driver drops the WHERE), and an `UPDATE SET` whose later assignment read an earlier one (MySQL gives it the new value: the sale's `status` now comes first). **First MySQL 8.4 run of the whole integration suite: 990 passed, 3 failed (the last one above), 32 skipped.**

**Stage 3 started (PostgreSQL for the branch server):** `branch-server/src/db/migrations/postgres/0035_baseline.sql` (made by `scripts/gen-pg-schema.mjs` from the SQLite migrations: 83 tables, 55 indexes, 173 triggers as plpgsql functions, the rows the migrations leave behind), `tests/db/schema-parity.test.ts` (the two engines build the same tables, columns, NOT NULLs, foreign keys, unique rules, indexes and triggers; a later SQLite migration needs a PostgreSQL twin), `src/index.ts` starts on the engine `DB_ENGINE` names (connect, migrate, seed), the tests run on PostgreSQL with `POS_TEST_ENGINE=postgres` / `npm run test:postgres`. Engine-neutral now: product search (SQLite keeps FTS5, the others use a case-insensitive LIKE), the reports' cost rounding (integer arithmetic), upserts (the existing column is qualified with its table), user names (`lower(username) = lower(?)`, a unique index on `lower(username)`). **The whole branch-server integration suite passes on PostgreSQL: 993 passed, 32 skipped (the SQLite-only ones: backups, the backup thread, the reports worker), 0 failed** (and 1571 on SQLite). Product differences found and fixed on the way: an upsert must name the table of the existing column, `GROUP_CONCAT`, camelCase column aliases (PostgreSQL folds them to lower case), the error handler only knew SQLite's constraint errors (`src/errors.ts` now maps a PostgreSQL foreign-key, unique or trigger error to the same 422/409 answers), and a non-numeric id or a NUL in an address now answers 404/400 instead of reaching the database. Tests look inside the database through `c.db` (the adapter), not the SQLite file. Not yet: MySQL/MariaDB schema (stage 4), backups of a server engine, HQ on PostgreSQL.

**Stage 1 built** (settings, drivers, test servers, conformance test). **Stage 2 built:** the branch server's business code runs through the adapter (`app.database`): the catalog, users, sign-in and sessions, settings, audit, reports and the backup routes joined the modules that were already converted, and `eslint.config.js` now forbids the raw SQLite handle in all of them. Also built: `Queryable.script()` (several statements, for the migrations), `migrateDatabase` / `migrationsDirFor` (the migration runner through the adapter; SQLite's files stay in `migrations/`, the other engines' go in `migrations/postgres/` and `migrations/mysql/`), `seedReferenceQ` and an adapter-based `create-admin`, and `Config.db` (the settings are read and validated at start; a program on another engine says "not yet" and stops). The old synchronous helpers nobody used any more are gone.

**What still ties the program to SQLite** (the list stage 3 works through; each marked `SQLITE-ONLY` in the code where it is in `src/`):

- `src/index.ts` and `app.ts` still open the SQLite file (`openDatabase`) and keep `app.db`, the raw handle, for the backup/restore code and the reports worker.
- **Product search** uses the FTS5 trigram index (`products_fts`): needs an engine-neutral search (a `LIKE` on a lower-cased name, or `pg_trgm` / a MySQL FULLTEXT index behind one function).
- **Reports** round a cost with `CAST(ROUND(x / 1000.0) AS INTEGER)` (the branch server's and HQ's `reports/queries.ts`): PostgreSQL and MySQL spell the cast differently; it needs a portable integer rounding that gives the same figures.
- `modules/sync/restore.ts` (`PRAGMA foreign_key_check`, `CAST(... AS INTEGER)`), `terminals/activity.ts` (`GROUP_CONCAT`), the sync capture triggers and outbox, the 186 append-only triggers and every migration: all SQLite SQL today.
- **Backups, restore, the pre-upgrade copy** use SQLite's online backup and `VACUUM INTO`.
- The legacy tools (`etl/`, `cli/rehearse.ts`, `cli/preflight.ts`, `cli/e2e-server.ts`, `backup/adopt.ts`, the synchronous `seedReference`/`seedTestData` and `migrate`) stay on SQLite on purpose: they work on throwaway files or on a legacy dump (a customer on another engine uses `db:move` after an import, stage 5).
- HQ (`cloud-hq`) has 2 files left on the raw handle (its backup code) and the same CAST in its reports; the online shop was already on the adapter.
- A portability trap for stage 3: inserting a row with an explicit id (the Walk-In customer, restored rows) does not advance a PostgreSQL identity sequence, so the sequence must be reset after such inserts.
