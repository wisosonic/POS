// Make a realistic shop in one database file (docs/09-load-test.md §7):
//
//   npm run make-shop --prefix branch-server -- --out ../.dev-data/shop.db
//   npm run make-shop --prefix branch-server -- --out <file> [--products 8000] [--customers 600] [--days 365] [--sales-per-day 80] [--seed 20261129] [--admin-password <pw>]
//
// A year of 80 sales a day is about 29,000 sales and takes a few minutes. It never touches a real database: it replaces the file you name.
// Without --admin-password the `admin` user gets a random password nobody knows; add one with `npm run create-admin`.
import { resolve } from 'node:path';
import { buildShop } from './build';
import { checkShop } from './invariants';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const num = (name: string) => {
  const v = flag(name);
  if (v === undefined) return undefined;
  const x = Number(v);
  if (!Number.isInteger(x) || x < 1) {
    process.stderr.write(`--${name} must be a whole number of at least 1\n`);
    process.exit(2);
  }
  return x;
};

const out = flag('out');
if (!out) {
  process.stderr.write('Say where to write it: --out <database file>\n');
  process.exit(2);
}

const summary = await buildShop({
  out: resolve(out),
  products: num('products'),
  customers: num('customers'),
  days: num('days'),
  salesPerDay: num('sales-per-day'),
  seed: num('seed'),
  adminPassword: flag('admin-password'),
  log: (m) => process.stdout.write(`${m}\n`),
});
process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n\nChecking that the money adds up...\n`);
const checks = checkShop(summary.file);
for (const c of checks) process.stdout.write(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}\n`);
if (checks.some((c) => !c.ok)) {
  process.stderr.write('The generated shop does not add up: it must not be used.\n');
  process.exit(1);
}
