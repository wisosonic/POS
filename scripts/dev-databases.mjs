#!/usr/bin/env node
// Throwaway database servers for testing the database choice (docs/25-database-engines.md §3), run as plain programs from the git-ignored
// folder .dev-data/dbservers: PostgreSQL 17 (from the npm package embedded-postgres), MySQL 8.4 and MariaDB 10.6 (the official Windows zips).
// They listen on 127.0.0.1 only, on their own ports, with a test user. Never point a real program at them.
//
//   node scripts/dev-databases.mjs install            download what is missing (about 450 MB the first time)
//   node scripts/dev-databases.mjs start [all|postgres|mysql|mariadb]
//   node scripts/dev-databases.mjs stop  [all|postgres|mysql|mariadb]
//   node scripts/dev-databases.mjs status
//   node scripts/dev-databases.mjs prune           drop the pos_t_* databases tests left behind
//
// `start` writes .dev-data/dbservers/servers.json: the settings the tests read (tests/helpers/databases.ts).
import { spawn, spawnSync } from 'node:child_process';
import { openSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, createWriteStream, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = join(root, '.dev-data', 'dbservers');
const USER = 'pos';
const PASSWORD = 'pos-test-pw';
const DATABASE = 'pos_test';

const SERVERS = {
  postgres: { port: 55432, label: 'PostgreSQL 17' },
  mysql: { port: 53306, label: 'MySQL 8.4', zip: 'mysql-8.4.3.zip', url: 'https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.3-winx64.zip', dir: 'mysql-8.4.3-winx64' },
  mariadb: { port: 53307, label: 'MariaDB 10.6', zip: 'mariadb-10.6.20.zip', url: 'https://archive.mariadb.org/mariadb-10.6.20/winx64-packages/mariadb-10.6.20-winx64.zip', dir: 'mariadb-10.6.20-winx64' },
};

const log = (m) => console.log(m);
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, ...opts });
const open = (port) =>
  new Promise((ok) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => (s.destroy(), ok(true)));
    s.on('error', () => ok(false));
    s.setTimeout(800, () => (s.destroy(), ok(false)));
  });
const waitFor = async (port, seconds, what) => {
  for (let i = 0; i < seconds * 2; i++) {
    if (await open(port)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not start listening on port ${port} in ${seconds} s (see the logs in ${base})`);
};

const pgBin = (name) => join(base, 'pg', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin', `${name}.exe`);
const sqlBin = (kind, name) => join(base, kind, SERVERS[kind].dir, 'bin', `${name}.exe`);

async function download(kind) {
  const s = SERVERS[kind];
  const zip = join(base, 'dl', s.zip);
  if (!existsSync(join(base, kind, s.dir))) {
    mkdirSync(join(base, 'dl'), { recursive: true });
    if (!existsSync(zip) || run('tar', ['-tf', zip]).status !== 0) {
      log(`downloading ${s.label} ...`);
      const res = await fetch(s.url);
      if (!res.ok) throw new Error(`could not download ${s.url}: ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), createWriteStream(zip));
    }
    log(`unpacking ${s.label} ...`);
    mkdirSync(join(base, kind), { recursive: true });
    const r = run('tar', ['-xf', zip, '-C', join(base, kind)]);
    if (r.status !== 0) throw new Error(`could not unpack ${zip}: ${r.stderr}`);
  }
}

async function install() {
  mkdirSync(base, { recursive: true });
  if (!existsSync(pgBin('postgres'))) {
    log('installing PostgreSQL (npm: embedded-postgres) ...');
    mkdirSync(join(base, 'pg'), { recursive: true });
    if (!existsSync(join(base, 'pg', 'package.json'))) writeFileSync(join(base, 'pg', 'package.json'), '{"name":"pg-binaries","private":true}');
    const r = run('npm', ['install', 'embedded-postgres@17.12.0-beta.19'], { cwd: join(base, 'pg'), shell: true });
    if (r.status !== 0) throw new Error(`npm install failed: ${r.stderr}`);
  }
  await download('mysql');
  await download('mariadb');
  log('installed.');
}

const sqlSetup = (kind) => {
  // root has no password and is reachable from this PC only (the server binds to 127.0.0.1)
  const statements = [
    `CREATE DATABASE IF NOT EXISTS ${DATABASE} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
    `CREATE USER IF NOT EXISTS '${USER}'@'127.0.0.1' IDENTIFIED BY '${PASSWORD}'`,
    `CREATE USER IF NOT EXISTS '${USER}'@'localhost' IDENTIFIED BY '${PASSWORD}'`,
    `GRANT ALL ON *.* TO '${USER}'@'127.0.0.1' WITH GRANT OPTION`, // the tests make and drop their own databases
    `GRANT ALL ON *.* TO '${USER}'@'localhost' WITH GRANT OPTION`,
  ].join('; ');
  const r = run(sqlBin(kind, 'mysql'), ['-u', 'root', '-h', '127.0.0.1', `--port=${SERVERS[kind].port}`, '-e', statements]);
  if (r.status !== 0) throw new Error(`could not set up the ${SERVERS[kind].label} test user: ${r.stderr}`);
};

// The binaries that come with embedded-postgres are only the server (no psql, no createdb): the test database is made through the `pg` driver
// the branch server already has installed.
async function ensurePostgresDatabase(port) {
  const pg = createRequire(join(root, 'branch-server', 'package.json'))('pg');
  const client = new pg.Client({ host: '127.0.0.1', port, user: USER, password: PASSWORD, database: 'postgres' });
  await client.connect();
  try {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
    if (found.rowCount === 0) await client.query(`CREATE DATABASE ${DATABASE}`);
  } finally {
    await client.end();
  }
}

async function startPostgres() {
  const dir = join(base, 'data-postgres');
  const { port } = SERVERS.postgres;
  if (await open(port)) {
    await ensurePostgresDatabase(port);
    return log(`PostgreSQL already answering on ${port}`);
  }
  if (!existsSync(join(dir, 'PG_VERSION'))) {
    log('PostgreSQL: first start, making the data folder ...');
    const pw = join(base, 'pg-pw.txt');
    writeFileSync(pw, PASSWORD);
    const r = run(pgBin('initdb'), ['-D', dir, '-U', USER, `--pwfile=${pw}`, '-A', 'scram-sha-256', '-E', 'UTF8', '--locale=C']);
    rmSync(pw, { force: true });
    if (r.status !== 0) throw new Error(`initdb failed: ${r.stderr}`);
  }
  // stdio is ignored on purpose: the server it starts keeps the pipes open, and a program waiting for them to close would wait for ever
  const r = run(pgBin('pg_ctl'), ['start', '-D', dir, '-o', `-p ${port} -c listen_addresses=127.0.0.1`, '-l', join(base, 'postgres.log'), '-w', '-t', '60'], { stdio: 'ignore' });
  if (r.status !== 0) throw new Error(`pg_ctl start failed (see ${join(base, 'postgres.log')})`);
  await waitFor(port, 30, 'PostgreSQL');
  await ensurePostgresDatabase(port);
  log(`PostgreSQL 17 on 127.0.0.1:${port}`);
}

async function startSql(kind) {
  const s = SERVERS[kind];
  const dir = join(base, `data-${kind}`);
  if (await open(s.port)) {
    sqlSetup(kind); // the test database and user, if something removed them
    return log(`${s.label} already answering on ${s.port}`);
  }
  if (!existsSync(dir)) {
    log(`${s.label}: first start, making the data folder ...`);
    if (kind === 'mysql') {
      const r = run(sqlBin('mysql', 'mysqld'), [`--datadir=${dir}`, '--initialize-insecure', '--console']);
      if (r.status !== 0) throw new Error(`mysqld --initialize failed: ${r.stderr?.slice(-400) ?? r.error?.message}`);
    } else {
      const r = run(sqlBin('mariadb', 'mysql_install_db'), [`--datadir=${dir}`]);
      if (r.status !== 0) throw new Error(`mysql_install_db failed: ${r.stderr?.slice(-400) ?? r.error?.message}`);
    }
  }
  const out = openSync(join(base, `${kind}.log`), 'a');
  const args =
    kind === 'mysql'
      ? [`--datadir=${dir}`, `--port=${s.port}`, '--bind-address=127.0.0.1', '--mysqlx=OFF', '--console']
      : [`--datadir=${dir}`, `--port=${s.port}`, '--bind-address=127.0.0.1', '--console'];
  const child = spawn(sqlBin(kind, 'mysqld'), args, { detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref();
  await waitFor(s.port, 90, s.label);
  sqlSetup(kind);
  log(`${s.label} on 127.0.0.1:${s.port}`);
}

async function stopOne(kind) {
  const s = SERVERS[kind];
  if (!(await open(s.port))) return log(`${s.label} is not running`);
  if (kind === 'postgres') run(pgBin('pg_ctl'), ['stop', '-D', join(base, 'data-postgres'), '-m', 'fast', '-w']);
  else run(sqlBin(kind, 'mysqladmin'), ['-u', 'root', '-h', '127.0.0.1', `--port=${s.port}`, 'shutdown']);
  log(`${s.label} stopped`);
}

async function writeServers() {
  const out = {};
  for (const [kind, s] of Object.entries(SERVERS))
    if (await open(s.port))
      out[kind] = { engine: kind === 'mariadb' ? 'mysql' : kind, flavour: kind, host: '127.0.0.1', port: s.port, user: USER, password: PASSWORD, database: DATABASE, ssl: kind === 'mysql' ? 'no-verify' : false };
  writeFileSync(join(base, 'servers.json'), JSON.stringify(out, null, 2));
}

const [cmd = 'status', which = 'all'] = process.argv.slice(2);
const kinds = which === 'all' ? Object.keys(SERVERS) : [which];
if (kinds.some((k) => !SERVERS[k])) throw new Error(`unknown server "${which}" (postgres, mysql, mariadb or all)`);

if (cmd === 'install') await install();
else if (cmd === 'start') {
  await install(); // only what is missing
  for (const k of kinds) await (k === 'postgres' ? startPostgres() : startSql(k));
  await writeServers();
} else if (cmd === 'stop') {
  for (const k of kinds) await stopOne(k);
  await writeServers();
} else if (cmd === 'prune') {
  // drop the test databases (pos_t_*) that tests left behind (a drop that Windows refused at the time)
  const servers = JSON.parse(readFileSync(join(base, 'servers.json'), 'utf8'));
  for (const [kind, cfg] of Object.entries(servers)) {
    if (kind === 'postgres') {
      const pg = createRequire(join(root, 'branch-server', 'package.json'))('pg');
      const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: 'postgres' });
      await c.connect();
      const names = (await c.query("SELECT datname FROM pg_database WHERE datname LIKE 'pos!_t!_%' ESCAPE '!'")).rows.map((r) => r.datname);
      for (const n of names) await c.query(`DROP DATABASE IF EXISTS ${n}`).catch((e) => log(`  could not drop ${n}: ${e.message}`));
      await c.end();
      log(`PostgreSQL: dropped ${names.length}`);
    } else {
      const my = createRequire(join(root, 'branch-server', 'package.json'))('mysql2/promise');
      const c = await my.createConnection({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined });
      const [rows] = await c.query("SELECT schema_name AS name FROM information_schema.schemata WHERE schema_name LIKE 'pos!_t!_%' ESCAPE '!'");
      // MariaDB on Windows sometimes leaves a half-written trigger file (*.TRG-) that makes DROP DATABASE refuse ("Directory not empty"): remove it first
      for (const r of rows) {
        const dir = join(base, `data-${kind}`, String(Object.values(r)[0]));
        if (existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith('.TRG-')) rmSync(join(dir, f), { force: true });
      }
      for (const r of rows) await c.query(`DROP DATABASE IF EXISTS ${Object.values(r)[0]}`).catch((e) => log(`  could not drop ${Object.values(r)[0]}: ${e.message}`));
      await c.end();
      log(`${SERVERS[kind].label}: dropped ${rows.length}`);
    }
  }
} else if (cmd === 'status') {
  for (const [k, s] of Object.entries(SERVERS)) log(`${s.label.padEnd(14)} ${(await open(s.port)) ? 'running' : 'stopped'} (port ${s.port})`);
} else {
  console.error('usage: node scripts/dev-databases.mjs install|start|stop|status [all|postgres|mysql|mariadb]');
  process.exit(2);
}
void readdirSync;
void readFileSync;
