import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Where the other projects are. The lab starts them as programs (docs/20): it needs `branch-server/` and `cloud-hq/`, each with its node_modules, next to it
// (the folder above this project), or in the folder named by STRESS_REPO.

export function repoRoot(): string {
  return resolve(process.env.STRESS_REPO ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
}

/** What is missing for a run to start, in words (empty when everything is there). */
export function missingParts(repo = repoRoot()): string[] {
  const out: string[] = [];
  for (const project of ['branch-server', 'cloud-hq']) {
    if (!existsSync(join(repo, project, 'package.json'))) out.push(`${project} is not in ${repo}`);
    else if (!existsSync(join(repo, project, 'node_modules')))
      out.push(`${project} is not installed (run "npm install" in its folder, or "npm run setup" at the top)`);
  }
  return out;
}
