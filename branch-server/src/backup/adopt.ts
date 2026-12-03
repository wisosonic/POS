// Take what HQ cannot give back out of an old backup, into a FRESH server (docs/24 §4, slice 2).
// HQ's mirror holds the money and stock history, not the shop's accounts, tills, settings or audit log. A nightly backup holds those. So the two are used
// together without merging anything: the fresh server adopts the backup's own tables here, and the history then comes from HQ (Replace server, docs/24 §3).
import { rm } from 'node:fs/promises';
import { BackupError, restoreBackup } from './backup';
import { migrate } from '../db/migrate';
import { openDatabase } from '../db/open';
import { seedReference } from '../db/seed';

type Sqlite = ReturnType<typeof openDatabase>;

/** In the order they go in (a till refers to its warehouse). Everything else is HQ's, history, or a cache the server rebuilds. */
export const ADOPTED_TABLES = ['warehouses', 'users', 'terminals', 'store_settings', 'payment_methods', 'audit_log'] as const;

export type AdoptResult = { adopted: Record<string, number> };

const columns = (db: Sqlite, schema: string, table: string): string[] =>
  (db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

/**
 * Copy the adopted tables of `backup` into the database at `to`, which must be a fresh install (no accounts, no history, not linked to HQ).
 * Nothing is changed unless every step works (one transaction). The server must be stopped.
 */
export async function adoptBackup(options: { backup: string; to: string; passphrase?: string }): Promise<AdoptResult> {
  const plain = `${options.to}.adopt-source`;
  await rm(plain, { force: true });
  await restoreBackup({ from: options.backup, to: plain, passphrase: options.passphrase, force: true }); // decrypts and checks the file, keeps it beside the target
  const target = migrateAndOpen(options.to);
  try {
    refuseIfUsed(target);
    const adopted: Record<string, number> = {};
    target.exec('PRAGMA foreign_keys = OFF'); // checked as a whole at the end; the seeded rows being replaced are referenced by each other
    target.prepare('ATTACH DATABASE ? AS old').run(plain);
    target
      .transaction(() => {
        // The fresh install's own rows (a first till, a "Main Stock" warehouse, the three payment methods, the settings row) are replaced by the old ones.
        for (const t of [...ADOPTED_TABLES].reverse()) if (t !== 'audit_log') target.prepare(`DELETE FROM main.${t}`).run();
        for (const t of ADOPTED_TABLES) {
          const have = new Set(columns(target, 'old', t));
          const cols = columns(target, 'main', t).filter((c) => have.has(c));
          const list = cols.map((c) => `"${c}"`).join(', ');
          adopted[t] = target.prepare(`INSERT INTO main.${t} (${list}) SELECT ${list} FROM old.${t}`).run().changes;
        }
        const admin = target.prepare(`SELECT 1 FROM main.users WHERE role = 'admin' AND active = 1 LIMIT 1`).get();
        if (!admin)
          throw new BackupError(
            'NO_ADMIN',
            'That backup has no active admin account, so nobody could sign in. Use the first-run page instead.',
          );
        const bad = target.prepare('PRAGMA foreign_key_check').all();
        if (bad.length > 0)
          throw new BackupError('INCONSISTENT', "The backup's accounts, tills and warehouses do not agree with each other.");
      })
      .immediate();
    target.exec('DETACH DATABASE old');
    return { adopted };
  } finally {
    target.close();
    for (const ext of ['', '-wal', '-shm']) await rm(plain + ext, { force: true });
  }
}

function migrateAndOpen(path: string): Sqlite {
  migrate(path);
  seedReference(path);
  return openDatabase(path);
}

/** Only a fresh install may adopt: anything else would mix two shops. */
function refuseIfUsed(db: Sqlite): void {
  const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const problems: string[] = [];
  if (n('SELECT COUNT(*) AS n FROM users') > 0) problems.push('it already has accounts (a first admin was made)');
  if (n('SELECT COUNT(*) AS n FROM audit_log') > 0) problems.push('it already has an audit log');
  if (
    n('SELECT COUNT(*) AS n FROM sales') +
      n('SELECT COUNT(*) AS n FROM register_sessions') +
      n('SELECT COUNT(*) AS n FROM stock_movements') >
    0
  )
    problems.push('it already has sales, registers or stock movements');
  if (n('SELECT COUNT(*) AS n FROM hq_link') > 0) problems.push('it is already connected to HQ');
  if (problems.length > 0)
    throw new BackupError(
      'NOT_FRESH',
      `This server cannot adopt a backup: ${problems.join('; ')}. Use a freshly installed server, before the first-run page.`,
    );
}
