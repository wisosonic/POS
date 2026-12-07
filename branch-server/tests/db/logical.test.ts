import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@pos/core/adapter';
import { DumpError, dumpDatabase, loadDump, validateDump, type DumpReport } from '@pos/core/logical';
import { DumpFileError, verifyDumpFile, writeDumpFile } from '@pos/core/dumpfile';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { MIGRATIONS_DIR } from '../../src/db/migrate';
import { startCtx, type TestCtx } from '../helpers/app';
import { openTestDatabase, testServers } from '../helpers/databases';

// The logical backup (docs/25-database-engines.md §5): a real branch database, after sales and a return, is written as rows and loaded into EVERY
// engine; what comes out equals what went in (per-table digests that do not depend on row order) and the money rules still hold.
const servers = await testServers();
const engines = [
  { name: 'sqlite', flavour: 'sqlite' as const, available: true },
  { name: 'postgres', flavour: 'postgres' as const, available: !!servers.postgres },
  { name: 'mysql 8', flavour: 'mysql' as const, available: !!servers.mysql },
  { name: 'mariadb', flavour: 'mariadb' as const, available: !!servers.mariadb },
];

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const collect = async (db: Database, now?: Date): Promise<{ lines: string[]; report: DumpReport }> => {
  const lines: string[] = [];
  const report = await dumpDatabase(db, async (l) => void lines.push(l), { now });
  return { lines, report };
};
async function* each(lines: string[]) {
  for (const l of lines) yield l;
}

let c: TestCtx;
let source: { lines: string[]; report: DumpReport };

beforeAll(async () => {
  c = await startCtx();
  const cashier = await c.login('cashier');
  await c.openRegister(cashier);
  // a cash sale, a sale on account (the registered customer owes it), and a return of part of the cash sale
  const cash = await c.http.post('/api/v1/sales').set(auth(cashier)).set('Idempotency-Key', 'k-cash').send(c.newSaleBody());
  expect(cash.status).toBe(201);
  const credit = await c.http
    .post('/api/v1/sales')
    .set(auth(cashier))
    .set('Idempotency-Key', 'k-credit')
    .send(
      c.newSaleBody({
        customerId: c.seed.customers.registered.id,
        items: [{ productId: c.seed.products.choc.id, qty: '2', unitPriceLbp: 50000 }],
        payments: [{ method: 'cash', currency: 'LBP', amount: 40000 }],
      }),
    );
  expect(credit.status).toBe(201);
  const manager = await c.login('manager');
  const ret = await c.http
    .post('/api/v1/returns')
    .set(auth(manager))
    .set('Idempotency-Key', 'k-return')
    .send({
      saleId: cash.body.id,
      items: [{ saleItemId: cash.body.items[0].id, qty: '1' }],
      reason: 'changed mind',
      refund: { method: 'cash', currency: 'LBP', amount: 75000 },
    });
  expect([200, 201]).toContain(ret.status);
  source = await collect(c.db);
}, 120_000);
afterAll(() => c?.close());

const invariants = async (db: Database) => ({
  sales: (await db.one<{ n: number; t: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(total_lbp), 0) AS t FROM sales'))!,
  badStock: (await db.one<{ n: number }>(
    'SELECT COUNT(*) AS n FROM stock_levels l WHERE l.qty_milli <> COALESCE((SELECT SUM(m.qty_milli_delta) FROM stock_movements m WHERE m.product_id = l.product_id AND m.warehouse_id = l.warehouse_id), 0)',
  ))!.n,
  badBalance: (await db.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM customers cu WHERE cu.balance_lbp <> COALESCE((SELECT SUM(s.rest_lbp) FROM sales s WHERE s.customer_id = cu.id AND s.status <> 'void'), 0)",
  ))!.n,
});

describe('the dump of a real branch database (US-OPS-db)', () => {
  it('says what it holds, in an order a load can follow, and is whole', async () => {
    const m = source.report.manifest;
    expect(m.format).toBe(1);
    expect(m.engine).toBe(c.db.engine);
    expect(m.schema).toMatch(/^\d{4}$/);
    expect(m.tables.indexOf('sales')).toBeGreaterThan(m.tables.indexOf('register_sessions')); // a table comes after the tables it points at
    expect(m.tables.indexOf('sale_items')).toBeGreaterThan(m.tables.indexOf('sales'));
    expect(m.tables).not.toContain('schema_migrations');
    expect(source.report.counts.sales).toBe(2);
    const checked = await validateDump(each(source.lines));
    expect(checked.digests).toEqual(source.report.digests);
  });

  it('a dump taken twice of the same moment has the same digests', async () => {
    expect((await collect(c.db)).report.digests).toEqual(source.report.digests);
  });
});

describe.each(engines)('loading it into $name', ({ flavour, available }) => {
  (available ? describe : describe.skip)('round trip', () => {
    it('everything comes back as it was: digests, counts and the money rules', async () => {
      const { db, cleanup } = await openTestDatabase(flavour, servers);
      try {
        await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
        const loaded = await loadDump(db, each(source.lines));
        expect(loaded.counts).toEqual(source.report.counts);
        // dump it again: the same rows, whatever engine holds them
        const again = await collect(db);
        expect(again.report.digests).toEqual(source.report.digests);
        expect(again.report.manifest.engine).toBe(db.engine);
        const mine = await invariants(db);
        expect(mine).toEqual(await invariants(c.db));
        expect(mine.badStock).toBe(0);
        expect(mine.badBalance).toBe(0);
        // the next ids carry on after the loaded ones (an id counter that did not move would collide)
        const next = await db.one<{ id: number }>("INSERT INTO suppliers (name) VALUES ('after the restore') RETURNING id");
        const top = await c.db.one<{ m: number }>('SELECT COALESCE(MAX(id), 0) AS m FROM suppliers');
        expect(next!.id).toBeGreaterThan(top!.m);
      } finally {
        await cleanup();
      }
    }, 180_000);

    it('loading REPLACES what the database holds (a restore keeps a copy first): loading twice gives the same database, history tables included', async () => {
      const { db, cleanup } = await openTestDatabase(flavour, servers);
      try {
        await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
        await loadDump(db, each(source.lines));
        await db.run("INSERT INTO suppliers (name) VALUES ('made after the first load')");
        await loadDump(db, each(source.lines));
        expect((await collect(db)).report.digests).toEqual(source.report.digests);
      } finally {
        await cleanup();
      }
    }, 180_000);
  });
});

describe('a damaged or wrong backup is refused and changes nothing (US-OPS-db)', () => {
  const rowsLine = () => source.lines.findIndex((l) => l.startsWith('{"rows"'));

  it('a changed value is found by the table footer', async () => {
    const bad = [...source.lines];
    const i = rowsLine();
    bad[i] = bad[i]!.replace(/\[\[(\d+)/, (_m, d: string) => `[[${Number(d) + 1000}`); // an id changes: the footer no longer adds up
    await expect(validateDump(each(bad))).rejects.toMatchObject({ code: 'DUMP_COUNT_MISMATCH' });
  });

  it('a backup cut short is found', async () => {
    await expect(validateDump(each(source.lines.slice(0, Math.floor(source.lines.length / 2))))).rejects.toMatchObject({
      code: expect.stringMatching(/DUMP_TRUNCATED|DUMP_INVALID/),
    });
  });

  it('text that is not a backup is refused', async () => {
    await expect(validateDump(each(['hello']))).rejects.toBeInstanceOf(DumpError);
    await expect(validateDump(each(['{"format":9,"tables":[]}']))).rejects.toMatchObject({ code: 'DUMP_INVALID' });
  });

  it('a backup of another schema is refused before anything is touched, and a failed load leaves the database as it was', async () => {
    const { db, cleanup } = await openTestDatabase('sqlite', servers);
    try {
      await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
      const before = (await collect(db)).report.digests;
      const other = [JSON.stringify({ ...JSON.parse(source.lines[0]!), schema: '0001' }), ...source.lines.slice(1)];
      await expect(loadDump(db, each(other))).rejects.toMatchObject({ code: 'DUMP_SCHEMA_MISMATCH' });
      // a damaged body fails halfway through the load: everything is rolled back
      const bad = [...source.lines];
      const i = rowsLine();
      bad[i] = bad[i]!.replace(/\[\[(\d+)/, (_m, d: string) => `[[${Number(d) + 1000}`); // an id changes: the footer no longer adds up
      await expect(loadDump(db, each(bad))).rejects.toBeInstanceOf(DumpError);
      expect((await collect(db)).report.digests).toEqual(before);
    } finally {
      await cleanup();
    }
  });
});

describe('the backup as a file (US-OPS-db)', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'pos-dumpfile-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is written, checked, and read back; encrypted with a passphrase, it needs it', async () => {
    const plain = join(dir, 'pos-20261205-020000.dump.gz');
    const written = await writeDumpFile(c.db, plain);
    expect(written.digests).toEqual(source.report.digests);
    expect((await verifyDumpFile(plain)).counts).toEqual(source.report.counts);

    const secret = join(dir, 'pos-20261205-020001.dump.gz.enc');
    await writeDumpFile(c.db, secret, { passphrase: 'a long enough passphrase' });
    expect(readFileSync(secret).subarray(0, 6).toString('latin1')).toBe('POSBK1');
    expect(readFileSync(secret).includes('Cedars')).toBe(false); // no product name in the clear
    expect((await verifyDumpFile(secret, 'a long enough passphrase')).digests).toEqual(source.report.digests);
    await expect(verifyDumpFile(secret)).rejects.toMatchObject({ code: 'PASSPHRASE_REQUIRED' });
    await expect(verifyDumpFile(secret, 'the wrong passphrase!')).rejects.toBeInstanceOf(DumpFileError);
  }, 60_000);

  it('a damaged file is found, and a failed write leaves nothing that looks like a backup', async () => {
    const good = join(dir, 'pos-20261205-030000.dump.gz');
    await writeDumpFile(c.db, good);
    const bytes = readFileSync(good);
    const damaged = join(dir, 'pos-20261205-030001.dump.gz');
    writeFileSync(damaged, bytes.subarray(0, Math.floor(bytes.length / 2)));
    await expect(verifyDumpFile(damaged)).rejects.toBeDefined();
    const garbled = join(dir, 'pos-20261205-030002.dump.gz');
    writeFileSync(garbled, gzipSync(Buffer.from(gunzipSync(bytes).toString('utf8').replace('"count":2', '"count":3'))));
    await expect(verifyDumpFile(garbled)).rejects.toMatchObject({ code: 'DUMP_COUNT_MISMATCH' });
    const failing = {
      ...c.db,
      engine: c.db.engine,
      snapshot: async () => {
        throw new Error('the read failed');
      },
    } as unknown as Database;
    const to = join(dir, 'pos-20261205-030003.dump.gz');
    await expect(writeDumpFile(failing, to)).rejects.toThrow('the read failed');
    expect(() => readFileSync(to)).toThrow();
    expect(() => readFileSync(`${to}.partial`)).toThrow();
  }, 60_000);
});

describe.each(engines)('a backup is a view of ONE moment and does not stop the program writing ($name)', ({ flavour, available }) => {
  (available ? it : it.skip)(
    'rows written while the dump runs are not in it, and the writer is not blocked',
    async () => {
      const { db, cleanup } = await openTestDatabase(flavour, servers);
      try {
        await migrateDatabase(db, migrationsDirFor(MIGRATIONS_DIR, db.engine));
        await db.run("INSERT INTO suppliers (name) VALUES ('before')");
        const lines: string[] = [];
        let wrote = 0;
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        const dump = dumpDatabase(db, async (line) => {
          lines.push(line);
          // hold the dump open after its first line, so the writer works in the middle of it
          if (lines.length === 1) await held;
        });
        await new Promise((r) => setTimeout(r, 200));
        const t0 = Date.now();
        await db.run("INSERT INTO suppliers (name) VALUES ('during')"); // would wait for ever if the dump held the writers' turn
        wrote = Date.now() - t0;
        release();
        const report = await dump;
        expect(wrote).toBeLessThan(5000);
        const suppliers = lines.filter((l) => l.startsWith('{"rows"') && l.includes('"before"'));
        expect(report.counts.suppliers).toBe(1);
        expect(suppliers.length).toBe(1);
        expect(lines.join('\n')).not.toContain('"during"');
        expect((await db.one<{ n: number }>('SELECT COUNT(*) AS n FROM suppliers'))!.n).toBe(2);
      } finally {
        await cleanup();
      }
    },
    120_000,
  );
});

void appendFileSync;
