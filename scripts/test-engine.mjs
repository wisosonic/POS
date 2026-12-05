#!/usr/bin/env node
// Runs a project's integration tests on another database engine (docs/25-database-engines.md §3).
//
//   node scripts/test-engine.mjs <postgres|mysql|mariadb> [vitest arguments...]
//
// It starts the throwaway database servers if they are not running (scripts/dev-databases.mjs), then runs the branch server's integration
// tests with POS_TEST_ENGINE set, so every test context gets a database of its own on that engine.
// Example: npm run test:integration:postgres --prefix branch-server -- tests/integration/sales.test.ts
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [engine, ...rest] = process.argv.slice(2);
if (!['postgres', 'mysql', 'mariadb'].includes(engine ?? '')) {
  console.error('usage: node scripts/test-engine.mjs <postgres|mysql|mariadb> [vitest arguments...]');
  process.exit(2);
}
const started = spawnSync(process.execPath, [join(root, 'scripts', 'dev-databases.mjs'), 'start', engine], { stdio: 'inherit' });
if (started.status !== 0) process.exit(started.status ?? 1);

const args = ['vitest', 'run', '--project', 'integration', '--no-file-parallelism', ...rest];
const run = spawnSync('npx', args, {
  cwd: join(root, 'branch-server'),
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, POS_TEST_ENGINE: engine },
});
process.exit(run.status ?? 1);
