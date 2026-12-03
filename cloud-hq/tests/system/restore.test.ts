import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../branch-server/core/src/open';
import { digestRows, SYNC_TABLES, type Digest, type FactRow } from '../../../branch-server/core/src/sync';
import { tableDigest } from '../../src/modules/facts/service';
import { adminAuth, startHq, type Hq } from '../helpers';
import { api, auth, startFreshBranch, until, type FreshBranch } from './freshBranch';

// Replacing a lost branch server (docs/24-restore-from-hq.md), with a real HQ and real branch servers over HTTP. One branch does every kind of business, its PC
// "dies", an HQ admin replaces its server, and a FRESH server takes its history back from HQ: every table identical, stock and receipt numbers carried on, and the
// next sale is the next id (HQ's old rows are never touched). Then the cases that must NOT work: a fresh server that connects the old way, a database that is not
// fresh, and what happens when the connection drops half-way. The catalog comes from HQ, as in a real chain.
let hq: Hq;
let src: FreshBranch;
let productId = 0;
const PRICE = 75000;
const key = () => crypto.randomUUID();
const status = async (x: FreshBranch) => (await x.http.get(`${api}/sync/status`).set(auth(x.admin))).body;
const inSync = async (x: FreshBranch) => (await x.http.get(`${api}/sync/verify`).set(auth(x.admin))).body.inSync === true;
const settled = async (x: FreshBranch) => {
  const s = await status(x);
  return s.restore === null && s.state === 'online';
};

/** A branch's own fingerprint of every synced table, read straight from its database file. */
function digestsOf(path: string): Record<string, Digest> {
  const db = openDatabase(path, { readonly: true });
  const out: Record<string, Digest> = {};
  for (const t of SYNC_TABLES)
    out[t.name] = digestRows(
      t,
      db.prepare(`SELECT ${t.columns.map((c) => c.name).join(', ')} FROM ${t.name} ORDER BY id`).all() as FactRow[],
    );
  db.close();
  return out;
}
const hqDigests = async (branchId: number) => {
  const out: Record<string, Digest> = {};
  for (const t of SYNC_TABLES) out[t.name] = await tableDigest(hq.app.database, branchId, t.name);
  return out;
};
const scalar = (path: string, sql: string) => {
  const db = openDatabase(path, { readonly: true });
  const v = db.prepare(sql).pluck().get();
  db.close();
  return v;
};
const stockOf = (path: string) => {
  const db = openDatabase(path, { readonly: true });
  const rows = db.prepare('SELECT product_id, warehouse_id, qty_milli FROM stock_levels ORDER BY product_id, warehouse_id').all();
  db.close();
  return rows;
};

// ---- business of every kind the branch can do once it is connected
const saleBody = (over: Record<string, unknown> = {}) => ({
  clientSaleId: key(),
  customerId: 1,
  items: [{ productId, qty: '1', unitPriceLbp: PRICE }],
  payments: [{ method: 'cash', currency: 'LBP', amount: PRICE }],
  ...over,
});
const sell = (x: FreshBranch, over: Record<string, unknown> = {}) =>
  x.http.post(`${api}/sales`).set(auth(x.cashier)).set('Idempotency-Key', key()).send(saleBody(over));
async function aDay(x: FreshBranch, tag: string) {
  const a = await sell(x);
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const sale = (await x.http.get(`${api}/sales/${a.body.id}`).set(auth(x.cashier))).body;
  expect(
    (
      await x.http
        .post(`${api}/returns`)
        .set(auth(x.admin))
        .set('Idempotency-Key', key())
        .send({
          saleId: a.body.id,
          items: [{ saleItemId: sale.items[0].id, qty: '1' }],
          reason: 'changed mind',
          refund: { method: 'cash', currency: 'LBP', amount: PRICE },
        })
    ).status,
  ).toBe(201);
  expect(
    (
      await x.http
        .post(`${api}/expenses`)
        .set(auth(x.admin))
        .send({ title: `Electricity ${tag}`, amountMinor: 200_000, currency: 'LBP' })
    ).status,
  ).toBe(201);
  expect(
    (
      await x.http
        .post(`${api}/services`)
        .set(auth(x.admin))
        .set('Idempotency-Key', key())
        .send({ costMinor: 0, feeMinor: 50000, currency: 'LBP' })
    ).status,
  ).toBe(201);
  expect((await sell(x, { payments: [{ method: 'whish', currency: 'LBP', amount: PRICE }] })).status).toBe(201); // a wallet payment
  expect(
    (
      await x.http
        .post(`${api}/wallets/counts`)
        .set(auth(x.admin))
        .send({
          balances: ['whish', 'omt'].flatMap((method) => ['LBP', 'USD'].map((currency) => ({ method, currency, amount: 0 }))),
        })
    ).status,
  ).toBeLessThan(300);
  const who = (
    await x.http
      .post(`${api}/customers`)
      .set(auth(x.cashier))
      .send({ name: `Credit ${tag}`, phone: tag === 'one' ? '03 111 222' : '03 333 444' })
  ).body as { id: number };
  expect((await sell(x, { customerId: who.id, payments: [] })).status).toBe(201); // on account
  expect(
    (
      await x.http
        .post(`${api}/customers/${who.id}/payments`)
        .set(auth(x.cashier))
        .set('Idempotency-Key', key())
        .send({ method: 'cash', currency: 'LBP', amount: 30000 })
    ).status,
  ).toBe(201);
}
const openRegister = (x: FreshBranch) =>
  x.http
    .post(`${api}/registers/open`)
    .set(auth(x.cashier))
    .send({
      terminalId: 'T1',
      openingBalances: [
        { method: 'cash', currency: 'USD', amount: 0 },
        { method: 'cash', currency: 'LBP', amount: 1_000_000 },
      ],
    });
const connectTo = (x: FreshBranch, code: string) => x.http.post(`${api}/sync/connect`).set(auth(x.admin)).send({ url: hq.url, code });
const replaceLost = async (id: number) =>
  (await hq.http.post(`${api}/branches/${id}/replace`).set(adminAuth).send({})).body.enrolCode as string;
let lostId = 0;
const spare: FreshBranch[] = [];
const fresh = async (options: { fetchImpl?: typeof fetch; adoptFrom?: string } = {}) => {
  const x = await startFreshBranch(options);
  spare.push(x);
  return x;
};
/** A connection that is slow to hand out rows, so a test can catch a restore while it is running. */
const slow = (): typeof fetch => async (input, init) => {
  if (String(input).includes('/sync/restore/rows')) await new Promise((r) => setTimeout(r, 400));
  return fetch(input, init);
};

beforeAll(async () => {
  hq = await startHq();
  const cat = (await hq.http.post(`${api}/categories`).set(adminAuth).send({ name: 'Grocery' })).body;
  productId = (
    await hq.http
      .post(`${api}/products`)
      .set(adminAuth)
      .send({ name: 'Towel', barcode: '5281000000999', priceMinor: PRICE, costMinor: 40000, categoryId: cat.id, unitId: 1 })
  ).body.id;
  src = await startFreshBranch();
  const code = (await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'LOST', name: 'Lost shop' })).body.enrolCode as string;
  expect((await connectTo(src, code)).status).toBe(200);
  expect(await until(async () => ((await src.http.get(`${api}/products?limit=5`).set(auth(src.admin))).body.data ?? []).length > 0)).toBe(
    true,
  ); // the catalog came down
  expect((await openRegister(src)).status).toBe(201);
  await aDay(src, 'one');
  await aDay(src, 'two');
  // a person the replacement will never have heard of: HQ holds no accounts, only the number on what she did
  expect(
    (
      await src.http
        .post(`${api}/users`)
        .set(auth(src.admin))
        .send({ username: 'ann', name: 'Ann', role: 'cashier', password: 'ann-password-1' })
    ).status,
  ).toBe(201);
  const ann = (await src.http.post(`${api}/auth/login`).send({ username: 'ann', password: 'ann-password-1' })).body.accessToken as string;
  expect((await src.http.post(`${api}/sales`).set(auth(ann)).set('Idempotency-Key', key()).send(saleBody())).status).toBe(201);
  expect(await until(() => inSync(src))).toBe(true);
  lostId = (await hq.app.database.one<{ id: number }>("SELECT id FROM branches WHERE code = 'LOST'"))!.id;
});
afterAll(async () => {
  for (const x of spare) await x.close();
  await src.close();
  await hq.close();
});

describe('a lost branch is replaced and its history comes back from HQ (US-restore)', () => {
  it('a fresh server takes over: every table identical, stock and receipt numbers carried on, and the next sale is the next id', async () => {
    const original = digestsOf(src.databasePath);
    expect(await hqDigests(lostId)).toEqual(original); // HQ holds exactly what the branch held
    const stock = stockOf(src.databasePath);
    const maxRef = scalar(src.databasePath, 'SELECT MAX(ref) FROM sales') as number;
    const maxId = scalar(src.databasePath, 'SELECT MAX(id) FROM sales') as number;
    const salesAtHq = original.sales.count;
    expect(salesAtHq).toBeGreaterThanOrEqual(6);

    // the PC dies. An HQ admin replaces its server: the old token stops at once
    const code = await replaceLost(lostId);
    expect(await until(async () => (await status(src)).state === 'refused')).toBe(true);

    const r = await fresh({ fetchImpl: slow() });
    const connected = await connectTo(r, code);
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);
    expect(connected.body.restore?.state).toBeTruthy(); // it is being restored, and it says so

    // while it is being restored it records nothing (a sale now would take an id HQ already holds)
    const blocked = await sell(r);
    expect([blocked.status, blocked.body.code]).toEqual([409, 'RESTORE_IN_PROGRESS']);
    expect((await r.http.get(`${api}/settings/public`).set(auth(r.cashier))).body.restoring).toBe(true);

    expect(await until(() => settled(r), 60_000)).toBe(true);
    // every synced table is identical to what the dead branch held, and HQ's mirror is untouched
    expect(digestsOf(r.databasePath)).toEqual(original);
    expect(await hqDigests(lostId)).toEqual(original);
    // the caches are rebuilt, and the receipt numbers go on above the highest
    expect(stockOf(r.databasePath)).toEqual(stock);
    expect(scalar(r.databasePath, "SELECT value FROM counters WHERE name = 'sale_ref'") as number).toBeGreaterThanOrEqual(maxRef);
    // nothing was queued to go back up, and everything restored is marked as already sent
    expect(scalar(r.databasePath, 'SELECT COUNT(*) FROM sync_outbox')).toBe(0);
    expect(scalar(r.databasePath, 'SELECT COUNT(*) FROM sync_snapshot WHERE done = 0')).toBe(0);
    expect(scalar(r.databasePath, 'SELECT capture FROM sync_control WHERE id = 1')).toBe(1);

    // the replacement carries on: its first sale takes the NEXT id and the NEXT receipt number, and HQ's old sales are never touched
    const old = (await hq.app.database.one<Record<string, unknown>>('SELECT * FROM sales WHERE branch_id = ? AND id = 1', [lostId]))!;
    const newSale = await sell(r);
    expect(newSale.status, JSON.stringify(newSale.body)).toBe(201);
    expect(newSale.body.id).toBe(maxId + 1);
    expect(newSale.body.ref).toBe(maxRef + 1);
    expect(await until(() => inSync(r))).toBe(true);
    expect((await hq.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM sales WHERE branch_id = ?', [lostId]))!.n).toBe(
      salesAtHq + 1,
    );
    expect(await hq.app.database.one('SELECT * FROM sales WHERE branch_id = ? AND id = 1', [lostId])).toEqual(old);
  });

  it('the people who made the history are placeholders: inactive, nobody can sign in as them, and the real accounts are not touched', async () => {
    const r = spare[0]!;
    const db = openDatabase(r.databasePath, { readonly: true });
    const users = db.prepare('SELECT id, username, name, role, active FROM users ORDER BY id').all() as {
      id: number;
      username: string;
      name: string;
      role: string;
      active: number;
    }[];
    const dangling = db.prepare('PRAGMA foreign_key_check').all();
    db.close();
    expect(dangling).toEqual([]); // every sale points at someone who exists
    // the replacement's own accounts (boss, till1) keep their numbers; the person it never had is a placeholder
    expect(users.slice(0, 2).map((u) => u.username)).toEqual(['boss', 'till1']);
    const former = users.find((u) => u.id === 3)!;
    expect(former).toMatchObject({ username: 'former-user-3', name: 'Former user 3', active: 0 });
    for (const guess of ['ann-password-1', 'former-user-3', 'some-other-guess', '!'])
      expect((await r.http.post(`${api}/auth/login`).send({ username: 'former-user-3', password: guess })).status).toBe(401);
    // and the next account made at the replacement goes on above the numbers history used
    const made = await r.http
      .post(`${api}/users`)
      .set(auth(r.admin))
      .send({ username: 'newcashier', name: 'New', role: 'cashier', password: 'new-password-1' });
    expect(made.status).toBe(201);
    expect(made.body.id).toBeGreaterThan(3);
  });

  it('the restore leaves the audit trail at HQ and at the branch, with no secret in it', async () => {
    const hqAudit = JSON.stringify(await hq.app.database.all('SELECT action, detail_json FROM hq_audit'));
    for (const a of ['branch.replace', 'branch.restore-start', 'branch.restore-done']) expect(hqAudit).toContain(a);
    expect(hqAudit).not.toMatch(/[A-Za-z0-9_-]{40,}/);
    const db = openDatabase(spare[0]!.databasePath, { readonly: true });
    const rows = db.prepare("SELECT action FROM audit_log WHERE action LIKE 'hq.restore%'").all() as { action: string }[];
    db.close();
    expect(rows.map((x) => x.action)).toContain('hq.restore-done');
  });
});

describe('what must NOT work', () => {
  it("a fresh server that connects the OLD way (a new code, no replace) is enrolled but refused: HQ's history is not overwritten", async () => {
    const beforeDigests = await hqDigests(lostId);
    const code = (await hq.http.post(`${api}/branches/${lostId}/enrol-code`).set(adminAuth).send({})).body.enrolCode as string;
    const rogue = await fresh();
    expect((await connectTo(rogue, code)).status).toBe(200);
    expect(await until(async () => (await status(rogue)).restore?.state === 'blocked')).toBe(true);
    // it records nothing (so it never starts again at sale 1), and its screens are told
    const sale = await sell(rogue);
    expect([sale.status, sale.body.code]).toEqual([409, 'RESTORE_IN_PROGRESS']);
    expect((await rogue.http.get(`${api}/settings/public`).set(auth(rogue.cashier))).body.restoring).toBe(true);
    // a blocked database cannot open a register either
    expect((await openRegister(rogue)).status).toBe(409);
    // HQ is exactly as it was
    expect(await hqDigests(lostId)).toEqual(beforeDigests);
    expect(
      (await hq.app.database.one<{ restore_state: string }>('SELECT restore_state FROM branches WHERE id = ?', [lostId]))!.restore_state,
    ).toBe('needed');
  });

  it('a database that is NOT fresh cannot be restored into (it would mix two histories); it says so and records nothing', async () => {
    const beforeDigests = await hqDigests(lostId);
    const used = await fresh();
    expect(await until(async () => ((await used.http.get(`${api}/settings/public`).set(auth(used.cashier))).body.name ?? '') !== '')).toBe(
      true,
    );
    expect((await openRegister(used)).status).toBe(201); // a register session: this database has been used
    const code = await replaceLost(lostId);
    expect((await connectTo(used, code)).status).toBe(200);
    expect(await until(async () => (await status(used)).restore?.state === 'failed')).toBe(true);
    const s = await status(used);
    expect(s.restore.error).toMatch(/already holds records/);
    expect(s.restore.error).toMatch(/fresh server/);
    expect((await sell(used)).body.code).toBe('RESTORE_IN_PROGRESS');
    expect(await hqDigests(lostId)).toEqual(beforeDigests);
    // disconnecting does not make it usable: the failure is final for this database
    await used.http.post(`${api}/sync/disconnect`).set(auth(used.admin));
    expect((await status(used)).restore.state).toBe('failed');
  });

  it('disconnecting during a restore makes the half-filled database final: it cannot be used', async () => {
    const half = await fresh({ fetchImpl: slow() });
    const code = await replaceLost(lostId);
    expect((await connectTo(half, code)).status).toBe(200);
    expect(await until(async () => (await status(half)).restore?.state === 'running')).toBe(true);
    await half.http.post(`${api}/sync/disconnect`).set(auth(half.admin));
    const s = await status(half);
    expect(s.restore.state).toBe('failed');
    expect(s.restore.error).toMatch(/disconnecting/);
  });
});

describe('a connection that drops half-way', () => {
  it('the restore continues where it stopped and ends identical, with nothing put back twice', async () => {
    let rowCalls = 0;
    let dropped = 0;
    const flaky: typeof fetch = async (input, init) => {
      if (String(input).includes('/sync/restore/rows')) {
        rowCalls++;
        if (rowCalls === 4 || rowCalls === 9) {
          dropped++;
          throw new TypeError('network down');
        }
      }
      return fetch(input, init);
    };
    const resumed = await fresh({ fetchImpl: flaky });
    const code = await replaceLost(lostId);
    expect((await connectTo(resumed, code)).status).toBe(200);
    expect(await until(() => settled(resumed), 60_000)).toBe(true);
    expect(dropped).toBe(2); // it really was interrupted, twice
    expect(digestsOf(resumed.databasePath)).toEqual(await hqDigests(lostId));
    expect(scalar(resumed.databasePath, 'SELECT COUNT(*) FROM sync_outbox')).toBe(0);
  });
});

describe('an old backup supplies the accounts, HQ supplies the history (US-restore-adopt)', () => {
  it('the people, tills and settings come from the backup (no placeholders), and the days the backup lacks come from HQ', async () => {
    // the nightly backup of the dead shop, taken now ...
    const backupFile = `${src.databasePath}.nightly`;
    const copy = openDatabase(src.databasePath, { readonly: true });
    await copy.backup(backupFile);
    copy.close();
    // ... and a sale made after it, which only HQ has (the backup is a day old)
    const code0 = await replaceLost(lostId);
    const middle = await fresh();
    expect((await connectTo(middle, code0)).status).toBe(200);
    expect(await until(() => settled(middle), 60_000)).toBe(true);
    expect((await sell(middle)).status).toBe(201);
    expect(await until(() => inSync(middle))).toBe(true);
    const atHq = await hqDigests(lostId);

    // the replacement adopts the backup BEFORE it ever starts, then connects and restores
    const r = await fresh({ adoptFrom: backupFile });
    expect(scalar(r.databasePath, 'SELECT COUNT(*) FROM sales')).toBe(0);
    const code = await replaceLost(lostId);
    expect((await connectTo(r, code)).status).toBe(200);
    expect(await until(() => settled(r), 60_000)).toBe(true);
    expect(digestsOf(r.databasePath)).toEqual(atHq); // the newest sale came from HQ, not the backup

    // Ann (account 3 in the dead shop) is herself, with her own password: not a placeholder
    const db = openDatabase(r.databasePath, { readonly: true });
    const ann = db.prepare('SELECT id, username, active FROM users WHERE id = 3').get();
    const placeholders = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE username LIKE 'former-user-%'`).get() as { n: number };
    db.close();
    expect(ann).toEqual({ id: 3, username: 'ann', active: 1 });
    expect(placeholders.n).toBe(0);
    expect((await r.http.post(`${api}/auth/login`).send({ username: 'ann', password: 'ann-password-1' })).status).toBe(200);
    expect((await sell(r)).status).toBe(201); // and it sells on
  });
});
