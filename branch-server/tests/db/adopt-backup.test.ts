import Database from 'better-sqlite3';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adoptBackup } from '../../src/backup/adopt';
import { migrate } from '../../src/db/migrate';
import { seedReference } from '../../src/db/seed';

// US-restore-adopt: a backup supplies what HQ cannot (accounts, tills, settings, audit log) to a FRESH server; HQ's restore then supplies the history (docs/24 §4).
let root: string;
let backup: string;
let n = 0;
const q = (path: string, sql: string, ...p: unknown[]) => {
  const d = new Database(path);
  try {
    return d.prepare(sql).all(...p) as Record<string, unknown>[];
  } finally {
    d.close();
  }
};
const exec = (path: string, sql: string) => {
  const d = new Database(path);
  try {
    d.exec(sql);
  } finally {
    d.close();
  }
};
const freshServer = () => {
  const p = join(root, `fresh-${++n}.db`);
  migrate(p);
  seedReference(p);
  return p;
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'pos-adopt-'));
  // The "dead shop": two accounts (ids 1 and 2), a second till with a device token, its own settings and an audit row.
  backup = join(root, 'old.db');
  migrate(backup);
  seedReference(backup);
  exec(
    backup,
    `INSERT INTO users (id, username, name, role, password_hash) VALUES (1, 'owner', 'Owner', 'admin', 'hash-1'), (2, 'sara', 'Sara', 'cashier', 'hash-2');
     INSERT INTO warehouses (id, name) VALUES (2, 'Back store');
     DELETE FROM terminals;
     INSERT INTO terminals (id, branch_id, warehouse_id, code, name, token_hash, created_at) VALUES (5, 1, 2, 'T5', 'Front till', 'tokenhash', '2026-01-01T00:00:00Z');
     UPDATE store_settings SET name = 'Old Shop', receipt_footer = 'Come again';
     INSERT INTO audit_log (user_id, action, entity, entity_id) VALUES (1, 'user.create', 'user', '2');`,
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('adopting a backup into a fresh server (US-restore-adopt)', () => {
  it('brings over the accounts with their ids and passwords, the tills with their tokens, the settings and the audit log', async () => {
    const to = freshServer();
    const r = await adoptBackup({ backup, to });
    expect(r.adopted).toMatchObject({ users: 2, terminals: 1, audit_log: 1 });
    expect(q(to, 'SELECT id, username, password_hash FROM users ORDER BY id')).toEqual([
      { id: 1, username: 'owner', password_hash: 'hash-1' },
      { id: 2, username: 'sara', password_hash: 'hash-2' },
    ]);
    expect(q(to, 'SELECT code, token_hash, warehouse_id FROM terminals')).toEqual([
      { code: 'T5', token_hash: 'tokenhash', warehouse_id: 2 },
    ]);
    expect(q(to, 'SELECT name, receipt_footer FROM store_settings')).toEqual([{ name: 'Old Shop', receipt_footer: 'Come again' }]);
    expect(q(to, 'SELECT name FROM warehouses ORDER BY id')).toEqual([{ name: 'Main Stock' }, { name: 'Back store' }]); // the backup's own two
    expect(q(to, 'SELECT action FROM audit_log')).toEqual([{ action: 'user.create' }]);
    expect(q(to, 'SELECT COUNT(*) AS n FROM sales')).toEqual([{ n: 0 }]); // no history: that comes from HQ
    expect(q(to, 'PRAGMA foreign_key_check')).toEqual([]);
  });

  it('leaves the temporary copy of the backup behind nowhere', async () => {
    const to = freshServer();
    await adoptBackup({ backup, to });
    expect(() => copyFileSync(`${to}.adopt-source`, join(root, 'x'))).toThrow();
  });

  it('refuses a server that already has accounts, history or an HQ link, and changes nothing', async () => {
    const used = freshServer();
    exec(used, `INSERT INTO users (username, name, role, password_hash) VALUES ('first', 'First', 'admin', 'h')`);
    await expect(adoptBackup({ backup, to: used })).rejects.toMatchObject({ code: 'NOT_FRESH' });
    expect(q(used, 'SELECT username FROM users')).toEqual([{ username: 'first' }]);

    const linked = freshServer();
    exec(
      linked,
      `INSERT INTO hq_link (id, hq_url, branch_token, hq_branch_id, hq_branch_code, hq_branch_name, connected_at) VALUES (1, 'http://hq', 't', 1, 'A', 'A', '2026-01-01T00:00:00Z')`,
    );
    await expect(adoptBackup({ backup, to: linked })).rejects.toMatchObject({ code: 'NOT_FRESH' });
  });

  it('refuses a backup with no active admin, and changes nothing', async () => {
    const weak = join(root, 'no-admin.db');
    migrate(weak);
    seedReference(weak);
    exec(weak, `INSERT INTO users (id, username, name, role, password_hash) VALUES (1, 'sara', 'Sara', 'cashier', 'h')`);
    const to = freshServer();
    await expect(adoptBackup({ backup: weak, to })).rejects.toMatchObject({ code: 'NO_ADMIN' });
    expect(q(to, 'SELECT COUNT(*) AS n FROM users')).toEqual([{ n: 0 }]);
    expect(q(to, 'SELECT name FROM warehouses')).toEqual([{ name: 'Main Stock' }]); // the fresh install's own rows are still there
  });
});
