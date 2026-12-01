// Makes the folder to copy onto a machine: ONE project, without what the machine builds for itself (node_modules, build output), without its tests and
// without any data. Copy the result (USB stick, network share, zip) to the machine, then run `npm install` (and `npm run build` for the till and HQ) there.
//
//   node scripts/pack-project.mjs <till|branch-server|cloud-hq|marketplace> <destination folder> [--force]
//   npm run pack:project -- till D:\transfer          (the same, from the top level)
//
// It writes <destination>/<project>. The rules are the ones `npm run test:sandbox` uses to prove a project runs alone (scripts/sandbox-chain.mjs imports
// them from here), so what this packs is what that test installs. Do NOT copy a folder by name with robocopy /XD: till/web/src/features/backups is source
// code, and an exclusion of every folder called "backups" would drop it and break the build.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECTS = ['till', 'branch-server', 'cloud-hq', 'marketplace'];
/** A folder with any of these names anywhere in the path is build output or tool output: the machine makes its own. */
export const SKIP_SEGMENTS = new Set(['node_modules', 'dist', 'test-results', 'playwright-report', 'coverage']);
/** Only at the top of a project (a source folder deeper down may have the same name). */
export const SKIP_TOP = new Set(['tests', 'data', 'backups', 'web/tests', 'agent/tests']);

/** Copies one project from `repo` to `dest` with the rules above. */
export function copyProject(repo, project, dest) {
  const from = join(repo, project);
  cpSync(from, dest, {
    recursive: true,
    filter: (src) => {
      const rel = relative(from, src).split(sep).join('/');
      if (rel === '') return true;
      if (rel.split('/').some((s) => SKIP_SEGMENTS.has(s))) return false;
      return !SKIP_TOP.has(rel);
    },
  });
}

function count(dir) {
  let files = 0;
  let bytes = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const c = count(p);
      files += c.files;
      bytes += c.bytes;
    } else {
      files++;
      bytes += statSync(p).size;
    }
  }
  return { files, bytes };
}

const NEXT = {
  till: ['npm install', 'npm run build'],
  'branch-server': ['npm install'],
  'cloud-hq': ['npm install', 'npm run build'],
  marketplace: ['npm install', 'npm run build'],
};

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter((a) => a !== '--force');
  const force = process.argv.includes('--force');
  const [project, destination] = args;
  if (!project || !destination || !PROJECTS.includes(project)) {
    console.error(`Usage: node scripts/pack-project.mjs <${PROJECTS.join('|')}> <destination folder> [--force]`);
    process.exit(2);
  }
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const target = join(resolve(destination), project);
  if (existsSync(target)) {
    if (!force) {
      console.error(`${target} already exists. Choose another folder, or add --force to replace it.`);
      process.exit(1);
    }
    rmSync(target, { recursive: true, force: true });
  }
  mkdirSync(dirname(target), { recursive: true });
  copyProject(repo, project, target);
  const { files, bytes } = count(target);
  console.log(`Packed ${project}: ${files} files, ${(bytes / 1024 ** 2).toFixed(1)} MB, in ${target}`);
  console.log(`Copy that folder to the machine, then in it run: ${NEXT[project].join('  and  ')}`);
}
