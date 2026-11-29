import { describe, it, expect } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseNewerError, migrateFrom } from '@pos/core/migrate';
import { openDatabase } from '@pos/core/open';
import { migrateCentral } from '../src/db/migrate';

// HQ has its own copy of the migrations runner and its own database: the same upgrade safety as the branch (docs/07 §5).
const REAL = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'db', 'migrations');

describe('US-ops: HQ upgrades safely', () => {
  it('an HQ database one migration behind is copied first, then brought up to date', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-upgrade-'));
    try {
      const names = readdirSync(REAL)
        .filter((f) => /^\d{4}_.+\.sql$/.test(f))
        .sort();
      const older = join(dir, 'older');
      mkdirSync(older);
      for (const n of names.slice(0, -1)) copyFileSync(join(REAL, n), join(older, n)); // the previous release
      const file = join(dir, 'hq.db');
      migrateFrom(older, file);

      const copies = join(dir, 'pre-upgrade');
      expect(migrateCentral(file, { upgradeCopyDir: copies })).toEqual([names[names.length - 1]]);
      expect(readdirSync(copies)).toHaveLength(1);
      expect(migrateCentral(file, { upgradeCopyDir: copies })).toEqual([]); // restarting the same version makes no second copy
      expect(readdirSync(copies)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a database made by a newer HQ is refused and changed in no way', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-upgrade-'));
    try {
      const file = join(dir, 'hq.db');
      migrateCentral(file);
      const w = openDatabase(file);
      w.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run('9999_from_a_newer_hq.sql');
      w.close();
      const copies = join(dir, 'pre-upgrade');
      expect(() => migrateCentral(file, { upgradeCopyDir: copies })).toThrow(DatabaseNewerError);
      expect(() => readdirSync(copies)).toThrow(); // no copy made either
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
