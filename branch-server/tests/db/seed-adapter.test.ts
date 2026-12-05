import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { connectDatabase } from '@pos/core/connect';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { createAdmin } from '../../src/cli/create-admin';
import { MIGRATIONS_DIR, migrate } from '../../src/db/migrate';
import { openDatabase } from '../../src/db/open';
import { seedReference, seedReferenceQ } from '../../src/db/seed';

// The adapter versions of the start-up steps (docs/25 §3): the migrations, the reference data and the first admin give the same database
// as the synchronous ones. SQLite only for now: the other engines get their schema in the next stage.
const dir = mkdtempSync(join(tmpdir(), 'pos-seed-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The time a row was made is the clock of the moment, not part of the data. */
const withoutClock = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'created_at' && k !== 'updated_at'));

const TABLES: [string, string][] = [
  ['store_settings', 'id'],
  ['payment_methods', 'code'],
  ['customers', 'id'],
  ['warehouses', 'id'],
  ['units', 'id'],
  ['exchange_rates', 'id'],
  ['counters', 'name'],
];

describe('start-up through the adapter gives the same database (US-OPS-db)', () => {
  it('migrateDatabase builds the same schema as the synchronous migrate, and seedReferenceQ the same reference data as seedReference', async () => {
    const legacyFile = join(dir, 'legacy.db');
    migrate(legacyFile);
    seedReference(legacyFile);
    const adapterFile = join(dir, 'adapter.db');
    const db = await connectDatabase({ engine: 'sqlite', file: adapterFile });
    try {
      const applied = await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
      expect(applied.length).toBeGreaterThan(30);
      await seedReferenceQ(db, {});
      await seedReferenceQ(db, {}); // idempotent

      const legacy = openDatabase(legacyFile, { readonly: true });
      const schema = (sql: string) => sql.replace(/\s+/g, ' ');
      const legacySchema = (
        legacy
          .prepare(
            "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY type, name",
          )
          .all() as { type: string; name: string; sql: string }[]
      ).map((r) => `${r.type} ${r.name} ${schema(r.sql ?? '')}`);
      const adapterSchema = (
        await db.all<{ type: string; name: string; sql: string }>(
          "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY type, name",
        )
      ).map((r) => `${r.type} ${r.name} ${schema(r.sql ?? '')}`);
      expect(adapterSchema).toEqual(legacySchema);

      for (const [table, key] of TABLES) {
        const a = await db.all<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY ${key}`);
        const l = legacy.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all() as Record<string, unknown>[];
        expect(a.map(withoutClock), table).toEqual(l.map(withoutClock));
      }
      legacy.close();
    } finally {
      await db.close?.();
    }
  });

  it('createAdmin makes an admin, then resets the same one (and audits both without the password)', async () => {
    const db = await connectDatabase({ engine: 'sqlite', file: join(dir, 'admin.db') });
    try {
      await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
      await seedReferenceQ(db);
      expect(await createAdmin(db, 'boss', 'hash-1')).toBe('created');
      expect(await createAdmin(db, 'boss', 'hash-2')).toBe('reset');
      const user = await db.one<{ role: string; password_hash: string; active: number }>(
        "SELECT role, password_hash, active FROM users WHERE username = 'boss'",
      );
      expect(user).toEqual({ role: 'admin', password_hash: 'hash-2', active: 1 });
      const audit = await db.all<{ action: string; after_json: string }>(
        "SELECT action, after_json FROM audit_log WHERE action LIKE 'user.%' ORDER BY id",
      );
      expect(audit.map((a) => a.action)).toEqual(['user.create', 'user.admin.reset']);
      expect(JSON.stringify(audit)).not.toContain('hash-');
    } finally {
      await db.close?.();
    }
  });
});
