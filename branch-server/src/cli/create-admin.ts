// Create (or reset the password of) an admin user.
//   npm run create-admin -w @pos/api -- <username> <password>
// The first admin has to be created this way, since every other user is created by an admin through the API.
// It goes through the database adapter, so it works on whichever engine the settings choose (docs/25-database-engines.md).
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { connectDatabase } from '@pos/core/connect';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import type { Database } from '@pos/core/adapter';
import { hashPassword } from '../auth/password';
import { loadConfig } from '../config';
import { MIGRATIONS_DIR } from '../db/migrate';
import { seedReferenceQ } from '../db/seed';
import { writeAuditQ } from '../modules/audit/service';

/** Make the admin, or reset the password of the one with this name. The hash is made before: nothing slow runs inside the transaction. */
export async function createAdmin(db: Database, username: string, hash: string): Promise<'created' | 'reset'> {
  return db.tx(async (tx) => {
    const existing = await tx.one<{ id: number }>('SELECT id FROM users WHERE lower(username) = lower(?)', [username]);
    if (existing) {
      await tx.run(`UPDATE users SET password_hash = ?, role = 'admin', active = 1, must_reset_password = 0 WHERE id = ?`, [
        hash,
        existing.id,
      ]);
      await writeAuditQ(tx, { userId: null, action: 'user.admin.reset', entity: 'user', entityId: existing.id, after: { via: 'cli' } });
      return 'reset' as const;
    }
    const row = await tx.one<{ id: number }>(
      `INSERT INTO users (username, name, role, password_hash) VALUES (?, ?, 'admin', ?) RETURNING id`,
      [username, username, hash],
    );
    await writeAuditQ(tx, {
      userId: null,
      action: 'user.create',
      entity: 'user',
      entityId: row!.id,
      after: { username, role: 'admin', via: 'cli' },
    });
    return 'created' as const;
  });
}

// Only when run as the command (the tests import `createAdmin`).
if (process.argv[1] && /create-admin\.[cm]?[jt]s$/.test(process.argv[1])) {
  const [username, password] = process.argv.slice(2);
  if (!username || !password || password.length < 8) {
    console.error('Usage: create-admin <username> <password (at least 8 characters)>');
    process.exit(1);
  }
  const config = loadConfig();
  if (config.db.engine === 'sqlite') mkdirSync(dirname(resolve(config.db.file)), { recursive: true }); // a first run has no data folder yet
  const db = await connectDatabase(config.db);
  try {
    await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
    await seedReferenceQ(db);
    await createAdmin(db, username, await hashPassword(password));
  } finally {
    await db.close?.();
  }
  process.stdout.write(`Admin "${username}" is ready.\n`);
}
