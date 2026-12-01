// Checks that the COPIES between projects still match their master (docs/11-multi-branch.md §8.3, CLAUDE.md "Copies").
// No project imports another, so some code exists in more than one folder on purpose. If one copy changes and the others do not, sale totals,
// barcode rules, the receipt or the sync format could quietly differ between the till, the branch server and HQ. Run it from anywhere:
//
//   node scripts/check-copies.mjs          (or: npm run check:copies)
//
// It reads files only and changes nothing. Exit code 0: every copy matches; 1: something drifted (it says which file, the first line that
// differs, and what to do). Line endings are ignored (a Windows checkout may turn LF into CRLF).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// `--root <folder>` checks another checkout of the repo (the self-test uses it on a temporary copy it has damaged on purpose).
const rootFlag = process.argv.indexOf('--root');
const root = rootFlag > 0 ? resolve(process.argv[rootFlag + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Folders and files that are build output or installed packages, never part of a copy. */
const SKIP = new Set(['node_modules', 'dist', 'coverage', '.vite']);
const skipFile = (name) => name.endsWith('.tsbuildinfo');

const text = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

/** Every file under `dir`, as a path relative to it, with / separators. */
function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      if (SKIP.has(name) || skipFile(name)) continue;
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(dir, full).split('\\').join('/'));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

/** The first line where two texts differ, for the message. */
function firstDifference(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if (x[i] !== y[i]) return { line: i + 1, master: x[i] ?? '(end of file)', copy: y[i] ?? '(end of file)' };
  return null;
}

const problems = [];
const notes = [];
const checked = { files: 0, pairs: 0 };

/** One master file against one copy: the copy must be identical. */
function sameFile(masterPath, copyPath, fix) {
  checked.files++;
  if (!existsSync(copyPath)) {
    problems.push({ copy: copyPath, what: 'is missing', fix });
    return;
  }
  const a = text(masterPath);
  const b = text(copyPath);
  if (a === b) return;
  problems.push({ copy: copyPath, master: masterPath, what: 'differs from its master', diff: firstDifference(a, b), fix });
}

/** A whole folder mirrored from the master: the same files, each identical. */
function mirrorTree(masterDir, copyDir) {
  checked.pairs++;
  const fix = `copy the files from ${rel(masterDir)} into ${rel(copyDir)}`;
  const master = listFiles(masterDir);
  const copy = new Set(listFiles(copyDir));
  for (const f of master) sameFile(join(masterDir, f), join(copyDir, f), fix);
  for (const f of copy) if (!master.includes(f)) problems.push({ copy: join(copyDir, f), what: 'is not in the master (extra file)', fix });
}

const rel = (p) => relative(root, p).split('\\').join('/');
const lines = (s) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

// ---------------------------------------------------------------- 1. shared/ : money, pricing, barcode, receipt, phone, payroll (the master is branch-server/shared)
for (const project of ['till', 'cloud-hq', 'stress-lab', 'marketplace']) mirrorTree(join(root, 'branch-server/shared'), join(root, project, 'shared'));

// ---------------------------------------------------------------- 2. core/ : the database layer. HQ's copy MAY diverge (docs/12), but only on purpose:
// a file that differs must be listed here with the reason, so a difference nobody meant cannot slip through.
const CORE_MAY_DIVERGE = {
  // 'src/example.ts': 'why HQ needs its own version',
};
{
  checked.pairs++;
  const masterDir = join(root, 'branch-server/core');
  const copyDir = join(root, 'cloud-hq/core');
  const inCopy = new Set(listFiles(copyDir));
  for (const f of listFiles(masterDir)) {
    if (!inCopy.has(f)) {
      notes.push(`${rel(join(masterDir, f))} exists only at the branch server (fine: HQ does not need it)`);
      continue;
    }
    if (f in CORE_MAY_DIVERGE) continue;
    sameFile(
      join(masterDir, f),
      join(copyDir, f),
      `copy ${rel(join(masterDir, f))} to ${rel(join(copyDir, f))}, or list the file in CORE_MAY_DIVERGE in scripts/check-copies.mjs with the reason`,
    );
  }
  for (const f of inCopy) if (!existsSync(join(masterDir, f))) notes.push(`${rel(join(copyDir, f))} exists only at HQ (fine: HQ's own)`);
}

// ---------------------------------------------------------------- 2b. the online shop's core/ : a SUBSET of the master (it has no sync or printer), each file identical
{
  checked.pairs++;
  const masterDir = join(root, 'branch-server/core');
  const copyDir = join(root, 'marketplace/core');
  for (const f of listFiles(copyDir)) {
    if (f === 'package.json' || f === 'tsconfig.json') continue; // its own list of exports
    if (!existsSync(join(masterDir, f))) {
      problems.push({ copy: join(copyDir, f), what: 'is not in the master (extra file)', fix: `remove it, or add it to ${rel(masterDir)} first` });
      continue;
    }
    sameFile(join(masterDir, f), join(copyDir, f), `copy ${rel(join(masterDir, f))} to ${rel(join(copyDir, f))}`);
  }
}

// ---------------------------------------------------------------- 3. the print agent's copy of the printer: the master plus the drawer option, and nothing else
// The agent adds ONE thing to the master (docs/19: the server decides whether the drawer may open, the agent passes it on). Any other
// difference (a changed PowerShell script, a changed error) means the two printers no longer behave the same way.
{
  checked.pairs++;
  const master = join(root, 'branch-server/core/src/printer.ts');
  const copy = join(root, 'till/agent/src/printer.ts');
  const ONLY_IN_COPY = [
    '/** `drawer`: the server decided this print may open the cash drawer (the first print of a sale that took cash, never a reprint). */',
    'export type PrintOptions = { drawer?: boolean };',
    'print(bytes: Uint8Array, printerName: string, opts?: PrintOptions): Promise<void>;',
  ];
  const ONLY_IN_MASTER = ['print(bytes: Uint8Array, printerName: string): Promise<void>;'];
  checked.files++;
  if (!existsSync(master) || !existsSync(copy)) problems.push({ copy, what: 'or its master is missing', fix: 'restore the file' });
  else {
    const m = lines(text(master));
    const c = lines(text(copy));
    const extraInCopy = c.filter((l) => !m.includes(l));
    const missingInCopy = m.filter((l) => !c.includes(l));
    const same = (got, want) => got.length === want.length && want.every((w) => got.includes(w));
    if (!same(extraInCopy, ONLY_IN_COPY) || !same(missingInCopy, ONLY_IN_MASTER)) {
      problems.push({
        copy,
        master,
        what: 'differs from its master by more than the drawer option',
        diff: { line: 0, master: missingInCopy.join(' | ') || '(nothing missing)', copy: extraInCopy.join(' | ') || '(nothing extra)' },
        fix: `bring the change into both ${rel(master)} and ${rel(copy)} (the agent's copy keeps only the drawer option as its extra)`,
      });
    }
  }
}

// ---------------------------------------------------------------- 4. the shared part of each project's code style (CLAUDE.md "Code style is per project too")
for (const project of ['cloud-hq', 'till', 'stress-lab', 'marketplace'])
  for (const f of ['.prettierrc.json', '.editorconfig', 'tsconfig.base.json'])
    sameFile(join(root, 'branch-server', f), join(root, project, f), `copy branch-server/${f} to ${project}/${f} (change one, change all three)`);

// ---------------------------------------------------------------- the answer
if (process.argv.includes('--verbose')) for (const n of notes) console.log(`  note: ${n}`);
if (problems.length === 0) {
  console.log(`OK: every copy matches its master (${checked.files} files in ${checked.pairs} places checked).`);
  process.exit(0);
}
console.error(`DRIFT: ${problems.length} copy problem(s). A copy must match its master, or the projects quietly disagree.\n`);
for (const p of problems) {
  console.error(`  ${rel(p.copy)} ${p.what}`);
  if (p.diff)
    console.error(
      p.diff.line > 0
        ? `    first difference at line ${p.diff.line}:\n      master: ${p.diff.master}\n      copy:   ${p.diff.copy}`
        : `    master only: ${p.diff.master}\n    copy only:   ${p.diff.copy}`,
    );
  console.error(`    fix: ${p.fix}`);
}
process.exit(1);
