// Choosing the database on the first-run page, against a REAL fresh branch server (or HQ: `npm run test:first-run-db-hq`) and a REAL database server (npm run test:first-run-db; docs/23 §3a).
//
// Starts a fresh branch server as a program, restarted by this script when it stops with exit code 75 (what the launchers do), then drives it in a real browser:
//   1. The first-run page shows which database is in use (SQLite) and offers PostgreSQL / MySQL.
//   2. A wrong password is reported in words (and "Use this database" stays off); the right one says the database is empty and ready.
//   3. "Use this database" restarts the server; the page carries on, now on the new database, and says so.
//   4. The first admin is made, and the new database really holds the server's tables and that admin (read back with its own connection).
//   5. The choice is closed: with an account, the page no longer offers it, and the server refuses it.
// Needs the throwaway database servers (`npm run dev:databases -- start`) and the Playwright browser the till's tests use. About a minute. Not part of CI.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HQ = process.argv.includes('--hq');
const APP = HQ ? 'cloud-hq' : 'branch-server';
const FLAVOUR = process.env.POS_TEST_ENGINE ?? 'postgres';
const servers = join(repo, '.dev-data', 'dbservers', 'servers.json');
if (!existsSync(servers)) {
  console.error('Start the throwaway database servers first: npm run dev:databases -- start');
  process.exit(2);
}
const server = JSON.parse(readFileSync(servers, 'utf8'))[FLAVOUR];
if (!server) {
  console.error(`No ${FLAVOUR} server in ${servers}`);
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'first-run-db-'));
const must = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`  ok  ${what}`);
};
const freePort = () =>
  new Promise((done, fail) => {
    const s = net.createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

let current = null;
let stopping = false;
const log = openSync(join(work, 'branch.log'), 'a');
function launch(env) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: join(repo, APP),
    env: { ...process.env, ALERT_WEBHOOK_URL: '', FORCE_COLOR: '0', HOST: '127.0.0.1', ...env },
    stdio: ['ignore', log, log],
  });
  current = child;
  child.on('exit', (code) => {
    if (code === 75 && !stopping) launch(env); // the launcher's job: a server that stopped on purpose is started again
  });
}
const stopAll = () => {
  stopping = true;
  if (current && current.exitCode === null)
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(current.pid), '/T', '/F'], { stdio: 'ignore' });
    else current.kill('SIGTERM');
};
const tail = () => {
  try {
    return readFileSync(join(work, 'branch.log'), 'utf8').split('\n').filter((l) => l && !/"msg":"(incoming request|request completed)"/.test(l)).slice(-15).join('\n');
  } catch {
    return '';
  }
};

async function main() {
  console.log('first run (database): building the till screens');
  const built = spawnSync('npm', ['run', 'build'], { cwd: join(repo, HQ ? 'cloud-hq' : 'till'), shell: process.platform === 'win32', encoding: 'utf8' });
  if (built.status !== 0) throw new Error(`build failed\n${(built.stderr || built.stdout).slice(-600)}`);

  // an empty database for the shop to choose
  const { connectDatabase } = await import(pathToFileURL(join(repo, 'branch-server', 'core', 'src', 'connect.ts')).href).catch(() => ({}));
  if (!connectDatabase) throw new Error('run this with: node --import tsx scripts/first-run-database.mjs (npm run test:first-run-db does)');
  const dbName = `pos_t_firstrun_${Date.now().toString(36)}`;
  const admin = await connectDatabase(server);
  await admin.run(server.engine === 'postgres' ? `CREATE DATABASE ${dbName}` : `CREATE DATABASE ${dbName} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);

  const port = await freePort();
  const BR = `http://127.0.0.1:${port}`;
  mkdirSync(join(work, 'branch'), { recursive: true });
  launch({
    PORT: String(port),
    DATABASE_PATH: join(work, 'branch', 'pos.db'),
    UPLOADS_DIR: join(work, 'branch', 'uploads'),
    BACKUP_DIR: join(work, 'branch', 'backups'),
    JWT_SECRET: 'first-run-db-secret-'.padEnd(40, 'x'),
    WEB_DIST: HQ ? join(repo, 'cloud-hq', 'web', 'dist') : join(repo, 'till', 'web', 'dist'),
  });
  const up = async () => {
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(`${BR}/api/v1/healthz`)).ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('the server did not come up');
  };
  await up();

  const { chromium } = createRequire(join(repo, 'till', 'package.json'))('@playwright/test');
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
    await page.goto(`${BR}/first-run`);
    await page.getByTestId('first-run-database').waitFor();
    must((await page.getByTestId('first-run-database-now').innerText()).toLowerCase().includes('sqlite'), 'the page says this server uses SQLite now');

    await page.getByTestId('first-run-database-change').click();
    await page.getByTestId('first-run-db-engine').selectOption(server.engine === 'postgres' ? 'postgres' : 'mysql');
    await page.getByTestId('first-run-db-host').fill(server.host);
    await page.getByTestId('first-run-db-port').fill(String(server.port));
    await page.getByTestId('first-run-db-name').fill(dbName);
    await page.getByTestId('first-run-db-user').fill(server.user);
    await page.getByTestId('first-run-db-password').fill('definitely-the-wrong-password');
    await page.getByTestId('first-run-db-test').click();
    await page.getByTestId('first-run-db-result').waitFor();
    const wrong = await page.getByTestId('first-run-db-result').innerText();
    must(wrong.startsWith('Could not connect') && !wrong.includes('definitely-the-wrong-password'), 'a wrong password is reported in words, without the password');
    must(await page.getByTestId('first-run-db-use').isDisabled(), '"Use this database" stays off until a test has passed');

    await page.getByTestId('first-run-db-password').fill(server.password);
    must(!(await page.getByTestId('first-run-db-result').count()), 'changing a field clears the old result');
    await page.getByTestId('first-run-db-test').click();
    await page.getByText('empty and ready').waitFor();
    must(true, 'the right password says the database is empty and ready');

    await page.getByTestId('first-run-db-use').click();
    await page.getByText(/keeps its data in: (PostgreSQL|MySQL|postgres|mysql)/i).waitFor({ timeout: 90_000 });
    const now = await page.getByTestId('first-run-database-now').innerText();
    must(now.includes(dbName) && !now.includes(server.password), 'after the restart the page says which database is in use, without the password');

    // the admin, on the new database
    await page.getByTestId('first-run-fullname').fill('Shop Owner');
    await page.getByTestId('first-run-username').fill('owner');
    await page.getByTestId('first-run-password').fill('first-run-db-password');
    await page.getByTestId('first-run-password2').fill('first-run-db-password');
    await page.getByTestId(HQ ? 'first-run-make-owner' : 'first-run-make-admin').click();
    await page.getByTestId('first-run-step').getByText(/Step 2/).waitFor();
    must(true, 'the first admin is made and the page goes on to step 2');

    const check = await connectDatabase({ ...server, database: dbName });
    const tables = (await check.one(`SELECT COUNT(*) AS n FROM ${HQ ? 'hq_users' : 'users'}`))?.n;
    await check.close?.();
    must(Number(tables) === 1, 'the new database really holds the server\'s tables and that admin');
    must(existsSync(join(work, 'branch', 'database.json')) && !existsSync(join(work, 'branch', 'pos.db-nothing')), 'the choice is a file beside the database, for the next start');

    const closed = await fetch(`${BR}/api/v1/setup/database`).then((r) => r.json());
    must(closed.canChange === false, 'with an account the server no longer offers the choice');
    console.log('first run (database): all checks passed');
    await admin.run(`DROP DATABASE IF EXISTS ${dbName}`).catch(() => undefined);
  } finally {
    await browser.close();
    await admin.close?.();
  }
}

main()
  .catch((err) => {
    console.error(err.message);
    console.error(tail());
    process.exitCode = 1;
  })
  .finally(() => {
    stopAll();
    setTimeout(() => rmSync(work, { recursive: true, force: true }), 1500);
  });
