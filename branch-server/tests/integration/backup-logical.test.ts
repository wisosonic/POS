import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyDumpFile } from '@pos/core/dumpfile';
import { dumpDatabase } from '@pos/core/logical';
import { applyPendingLogicalRestore, pendingRestorePath } from '../../src/backup/pending';
import { MIGRATIONS_DIR } from '../../src/db/migrate';
import { TEST_ENGINE, startCtx, type TestCtx } from '../helpers/app';

// US-OPS-db: a database on PostgreSQL or MySQL/MariaDB is backed up as rows by the program itself (docs/25-database-engines.md §5), through the same
// Backups screen's routes, and a restore puts the data back as it was. (On SQLite the backup is its own online copy: tests/integration/backup.test.ts.)
const SERVER = TEST_ENGINE !== 'sqlite';
const PASS = 'a long enough passphrase';
const api = '/api/v1';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

(SERVER ? describe : describe.skip)('backups of a server engine', () => {
  let c: TestCtx;
  let dir: string;
  let admin: string;
  let cashier: string;
  let restarts = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pos-bk-'));
    c = await startCtx({
      backup: { dir: join(dir, 'backups'), passphrase: PASS, at: '02:00', keep: 30 },
      restart: () => void (restarts += 1),
    });
    admin = await c.login('admin');
    cashier = await c.login('cashier');
    await c.openRegister(cashier);
  }, 120_000);
  afterAll(async () => {
    await c?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const sell = (key: string) => c.http.post(`${api}/sales`).set(auth(cashier)).set('Idempotency-Key', key).send(c.newSaleBody());
  const salesCount = async () => (await c.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n;

  it('is configured, and an admin takes one: rows, gzipped, encrypted with the passphrase, listed on the screen', async () => {
    expect((await c.http.get(`${api}/backups`).set(auth(admin))).body).toMatchObject({ configured: true, encrypted: true });
    expect((await sell('b1')).status).toBe(201);
    const res = await c.http.post(`${api}/backups`).set(auth(admin));
    expect(res.status).toBe(201);
    expect(res.body.file).toMatch(/^pos-\d{8}-\d{6}\.dump\.gz\.enc$/);
    expect(res.body.encrypted).toBe(true);
    const list = (await c.http.get(`${api}/backups`).set(auth(admin))).body;
    expect(list.files.map((f: { file: string }) => f.file)).toContain(res.body.file);
    expect(list.lastRun).toMatchObject({ ok: true });
    expect(readdirSync(join(dir, 'backups')).some((f) => f.endsWith('.partial') || f.endsWith('.tmp'))).toBe(false);
  }, 120_000);

  it('a restore puts the data back as it was at the backup: what was sold after it is gone, and the backup is not used up', async () => {
    const before = await salesCount();
    const made = (await c.http.post(`${api}/backups`).set(auth(admin))).body.file as string;
    expect((await sell('b2')).status).toBe(201);
    expect(await salesCount()).toBe(before + 1);

    const res = await c.http.post(`${api}/backups/restore`).set(auth(admin)).send({ file: made, confirm: true });
    expect(res.status).toBe(202);
    expect(res.body.safetyBackup).toMatch(/\.dump\.gz\.enc$/);
    await new Promise((r) => setTimeout(r, 900)); // the server asks to be restarted a moment after answering
    expect(restarts).toBeGreaterThan(0);

    // the restart: the note is applied before the database is used
    const note = pendingRestorePath(c.databasePath);
    expect(existsSync(note)).toBe(true);
    const words = await applyPendingLogicalRestore(c.db, {
      databasePath: c.databasePath,
      passphrase: PASS,
      uploadsDir: join(dir, 'uploads'),
      backupDir: join(dir, 'backups'),
      migrationsDir: MIGRATIONS_DIR,
    });
    expect(words).toMatch(/^restored /);
    expect(existsSync(note)).toBe(false);
    expect(await salesCount()).toBe(before);
    // the schema, the money rules and the ids still work: the next sale takes the next number
    const next = await sell('b3');
    expect(next.status).toBe(201);
    expect((await c.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n).toBe(before + 1);
    const bad = await c.db.one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM stock_levels l WHERE l.qty_milli <> COALESCE((SELECT SUM(m.qty_milli_delta) FROM stock_movements m WHERE m.product_id = l.product_id AND m.warehouse_id = l.warehouse_id), 0)',
    );
    expect(bad!.n).toBe(0);
  }, 180_000);

  it('a backup that is damaged is refused before anything is touched, and the data stays', async () => {
    const before = await salesCount();
    const files = (await c.http.get(`${api}/backups`).set(auth(admin))).body.files as { file: string }[];
    const target = files[0]!.file;
    const { readFileSync } = await import('node:fs');
    const path = join(dir, 'backups', target);
    const bytes = readFileSync(path);
    bytes[bytes.length - 40] = bytes[bytes.length - 40]! ^ 0xff; // one byte of the encrypted body
    writeFileSync(path, bytes);
    const res = await c.http.post(`${api}/backups/restore`).set(auth(admin)).send({ file: target, confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('BACKUP_UNUSABLE');
    expect(existsSync(pendingRestorePath(c.databasePath))).toBe(false);
    expect(await salesCount()).toBe(before);
  }, 120_000);

  it('a backup of the wrong kind (a SQLite file) is refused with a clear answer', async () => {
    // a SQLite-style name that the list would show if one were there: the route checks kind before anything else
    writeFileSync(join(dir, 'backups', 'pos-20200101-000000.db'), 'not a database');
    const res = await c.http.post(`${api}/backups/restore`).set(auth(admin)).send({ file: 'pos-20200101-000000.db', confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('BACKUP_WRONG_KIND');
  });

  it('a restore that fails after the tables were rebuilt puts the data as it was back: the database is never left empty', async () => {
    const before = await salesCount();
    // a backup that reads fine on its own (every footer adds up) but is of another schema number: only the load can tell
    const lines: string[] = [];
    await dumpDatabase(c.db, async (l) => void lines.push(l));
    lines[0] = JSON.stringify({ ...JSON.parse(lines[0]!), schema: '0001' });
    const odd = join(dir, 'backups', 'pos-20000101-000000.dump.gz');
    writeFileSync(odd, gzipSync(`${lines.join('\n')}\n`));
    expect((await verifyDumpFile(odd)).counts.sales).toBe(before);
    writeFileSync(pendingRestorePath(c.databasePath), JSON.stringify({ from: odd }));
    const words = await applyPendingLogicalRestore(c.db, {
      databasePath: c.databasePath,
      passphrase: PASS,
      uploadsDir: join(dir, 'uploads'),
      backupDir: join(dir, 'backups'),
      migrationsDir: MIGRATIONS_DIR,
    });
    expect(words).toMatch(/^restore FAILED/);
    expect(words).toContain('put back');
    expect(await salesCount()).toBe(before);
    expect((await sell('b4')).status).toBe(201); // and the program carries on
  }, 180_000);
});
