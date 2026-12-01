// Self-test of scripts/check-copies.mjs:  node --test scripts/check-copies.test.mjs   (npm run test:copies)
// It copies only the folders the check reads into a temporary folder, damages one copy at a time on purpose, and expects the check to say so.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repo, 'scripts', 'check-copies.mjs');
const KEEP = ['branch-server/shared', 'till/shared', 'cloud-hq/shared', 'stress-lab/shared', 'marketplace/shared', 'branch-server/core', 'cloud-hq/core', 'marketplace/core'];
const STYLE = ['.prettierrc.json', '.editorconfig', 'tsconfig.base.json'];
let base;
let work;

const run = () => spawnSync(process.execPath, [script, '--root', work], { encoding: 'utf8' });
const edit = (file, fn) => {
  const p = join(work, file);
  writeFileSync(p, fn(readFileSync(p, 'utf8')));
};
const skip = (src) => !['node_modules', 'dist', 'coverage'].includes(basename(src)) && !src.endsWith('.tsbuildinfo');

before(() => {
  base = mkdtempSync(join(tmpdir(), 'copies-base-'));
  for (const k of KEEP) cpSync(join(repo, k), join(base, k), { recursive: true, filter: skip });
  cpSync(join(repo, 'till/agent/src/printer.ts'), join(base, 'till/agent/src/printer.ts'), { recursive: true });
  for (const p of ['branch-server', 'cloud-hq', 'till', 'stress-lab', 'marketplace']) for (const f of STYLE) cpSync(join(repo, p, f), join(base, p, f));
});
after(() => {
  rmSync(base, { recursive: true, force: true });
  if (work) rmSync(work, { recursive: true, force: true });
});
beforeEach(() => {
  if (work) rmSync(work, { recursive: true, force: true });
  work = mkdtempSync(join(tmpdir(), 'copies-work-'));
  cpSync(base, work, { recursive: true });
});

describe('check-copies', () => {
  it('the real repository passes (no copy has drifted)', () => {
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /^OK: every copy matches/);
  });

  it('an untouched copy of the folders passes', () => {
    assert.equal(run().status, 0);
  });

  it('line endings do not count (a Windows checkout may turn LF into CRLF)', () => {
    edit('till/shared/src/money.ts', (s) => s.replace(/\r?\n/g, '\r\n'));
    assert.equal(run().status, 0);
  });

  it('a changed shared file at the till is named, with the first line that differs', () => {
    edit('till/shared/src/money.ts', (s) => '// drifted\n' + s);
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /till\/shared\/src\/money\.ts differs from its master/);
    assert.match(r.stderr, /first difference at line 1/);
    assert.match(r.stderr, /master:/);
  });

  it('a changed shared file at HQ is named too', () => {
    appendFileSync(join(work, 'cloud-hq/shared/src/barcode.ts'), '\nexport const sneaky = 1;\n');
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cloud-hq\/shared\/src\/barcode\.ts differs/);
  });

  it('the stress lab’s copy is checked too', () => {
    appendFileSync(join(work, 'stress-lab/shared/src/pricing.ts'), '\nexport const sneaky = 1;\n');
    edit('stress-lab/.editorconfig', (s) => s + '\n# drifted\n');
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /stress-lab\/shared\/src\/pricing\.ts differs/);
    assert.match(r.stderr, /stress-lab\/\.editorconfig differs/);
  });

  it('a missing file and an extra file in a mirrored folder are both caught', () => {
    rmSync(join(work, 'till/shared/src/money.ts'));
    writeFileSync(join(work, 'cloud-hq/shared/src/extra.ts'), 'export {};\n');
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /till\/shared\/src\/money\.ts is missing/);
    assert.match(r.stderr, /cloud-hq\/shared\/src\/extra\.ts is not in the master/);
  });

  it('a change to the master with no change to the copies is caught (the usual mistake)', () => {
    edit('branch-server/shared/src/money.ts', (s) => s + '\nexport const newRule = 1;\n');
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /till\/shared\/src\/money\.ts differs/);
    assert.match(r.stderr, /cloud-hq\/shared\/src\/money\.ts differs/);
  });

  it('the sync contract and the migrations runner must be the same at HQ and the branch server', () => {
    edit('cloud-hq/core/src/sync.ts', (s) => s.replace('SYNC_PROTOCOL = 1', 'SYNC_PROTOCOL = 2'));
    edit('cloud-hq/core/src/migrate.ts', (s) => s + '\n// local change\n');
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cloud-hq\/core\/src\/sync\.ts differs/);
    assert.match(r.stderr, /cloud-hq\/core\/src\/migrate\.ts differs/);
  });

  it('a file only the branch server has (the printer) is not an error', () => {
    assert.ok(existsSync(join(work, 'branch-server/core/src/printer.ts')));
    assert.ok(!existsSync(join(work, 'cloud-hq/core/src/printer.ts')));
    assert.equal(run().status, 0);
  });

  it('the agent’s printer may add the drawer option and nothing else', () => {
    edit('till/agent/src/printer.ts', (s) => s + '\nexport const another = 1;\n');
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /till\/agent\/src\/printer\.ts differs from its master by more than the drawer option/);
    assert.match(r.stderr, /export const another = 1;/);
  });

  it('a changed line inside the printer itself (not the drawer option) is caught', () => {
    const line = readFileSync(join(work, 'till/agent/src/printer.ts'), 'utf8')
      .split('\n')
      .find((l) => l.includes('WritePrinter'));
    assert.ok(line, 'the printer file has a spooler line to change');
    edit('till/agent/src/printer.ts', (s) => s.replace(line, line + ' // changed'));
    assert.equal(run().status, 1);
  });

  it('the master printer changing alone is caught too (the agent would no longer match it)', () => {
    edit('branch-server/core/src/printer.ts', (s) => s + '\nexport const masterOnly = 1;\n');
    assert.equal(run().status, 1);
  });

  it('a style file that differs is caught', () => {
    edit('till/.prettierrc.json', (s) => s.replace('{', '{ "semi": false,'));
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /till\/\.prettierrc\.json differs/);
  });

  it('it only reads: the damaged copy is exactly as the test left it', () => {
    edit('till/shared/src/money.ts', (s) => s + '\n// x\n');
    const before = readFileSync(join(work, 'till/shared/src/money.ts'), 'utf8');
    run();
    assert.equal(readFileSync(join(work, 'till/shared/src/money.ts'), 'utf8'), before);
  });
  it('a changed file in the online shop copy of the core is named, and so is its copy of shared', () => {
    edit('marketplace/core/src/adapter.ts', (s) => '// drifted\n' + s);
    let r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /marketplace\/core\/src\/adapter\.ts/);
    edit('marketplace/core/src/adapter.ts', (s) => s.replace('// drifted\n', ''));
    edit('marketplace/shared/src/phone.ts', (s) => '// drifted\n' + s);
    r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /marketplace\/shared\/src\/phone\.ts/);
  });
});
