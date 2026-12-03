import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { digestRows, RESTORE_ORDER, syncTable, type Digest } from '../../branch-server/core/src/sync';
import { adminAuth, branchAuth, startHq, type Hq } from './helpers';

// HQ's side of replacing a lost branch (docs/24-restore-from-hq.md): a branch whose database is not the one HQ knows is refused its facts (they would overwrite
// the old history), an admin replaces the server, and HQ gives the branch's own rows back, only to that branch, only while a restore is under way, and only
// closes the restore when the branch's fingerprints equal its mirror. Facts are posted by hand; the whole thing with real branches is in tests/system/restore.test.ts.
let hq: Hq;
const api = '/api/v1';
const A = 'instance-A-aaaaaaaaaaaaaaaa';
const B = 'instance-B-bbbbbbbbbbbbbbbb';
const C = 'instance-C-cccccccccccccccc';

const makeBranch = async (code: string, kind: 'sale' | 'stock' = 'sale') => {
  const made = await hq.http.post(`${api}/branches`).set(adminAuth).send({ code, name: code, kind });
  return { id: made.body.branch.id as number, code: made.body.enrolCode as string };
};
const enrol = (code: string, instance?: string) => hq.http.post(`${api}/sync/enrol`).send({ code, ...(instance ? { instance } : {}) });
const withInstance = (token: string, instance?: string) => ({
  ...branchAuth(token),
  ...(instance ? { 'x-branch-instance': instance } : {}),
});
const ping = (token: string, instance?: string) => hq.http.get(`${api}/sync/ping`).set(withInstance(token, instance));
const facts = (token: string, instance: string | undefined, rows: unknown[]) =>
  hq.http.post(`${api}/sync/facts`).set(withInstance(token, instance)).send({ rows });
/** A register session: one of the kinds of record that make a branch's history worth protecting (HQ refuses a different database only when there is some). */
const history = () => ({
  tbl: 'register_sessions',
  pk: 1,
  op: 'u',
  row: {
    id: 1,
    terminal_id: 'T1',
    opened_by: 7,
    opened_at: '2026-11-28T08:00:00.000Z',
    closed_by: null,
    closed_at: null,
    status: 'open',
    legacy_id: null,
  },
});
const category = (id: number, name: string) => ({ tbl: 'expense_categories', pk: id, op: 'u', row: { id, name, legacy_id: null } });
const state = async (id: number) =>
  (await hq.app.database.one<{ restore_state: string | null; instance_id: string | null }>(
    'SELECT restore_state, instance_id FROM branches WHERE id = ?',
    [id],
  ))!;
const count = async (sql: string, p: (number | string)[] = []) => (await hq.app.database.one<{ n: number }>(sql, p))!.n;

beforeAll(async () => {
  hq = await startHq();
});
afterAll(() => hq.close());

describe('a branch whose database is not the one HQ knows is refused (US-restore-guard)', () => {
  it('the first database HQ hears from is remembered, and the same one keeps working', async () => {
    const b = await makeBranch('GUARD1');
    const token = (await enrol(b.code, A)).body.token as string;
    expect((await state(b.id)).instance_id).toBe(A);
    expect((await facts(token, A, [category(1, 'Rent')])).status).toBe(200);
    expect((await ping(token, A)).body.restore).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM expense_categories WHERE branch_id = ?', [b.id])).toBe(1);
  });

  it('a branch with older software that sends no identity is not compared', async () => {
    const b = await makeBranch('GUARD2');
    const token = (await enrol(b.code)).body.token as string;
    expect((await facts(token, undefined, [category(1, 'Rent')])).status).toBe(200);
    expect((await state(b.id)).instance_id).toBeNull(); // nothing was recorded: no identity was said
  });

  it('a DIFFERENT database with history is refused its facts, nothing is overwritten, and the branch is told why', async () => {
    const b = await makeBranch('GUARD3');
    const token = (await enrol(b.code, A)).body.token as string;
    await facts(token, A, [category(1, 'Rent'), history()]);

    // the same token, but another database (an older backup restored, or a fresh install that took the token): it starts again at id 1
    const sneaky = await facts(token, B, [category(1, 'OVERWRITTEN')]);
    expect(sneaky.status).toBe(409);
    expect(sneaky.body.code).toBe('BRANCH_RESTORE_REQUIRED');
    expect(sneaky.body.restore).toBe('needed');
    expect(
      (await hq.app.database.one<{ name: string }>('SELECT name FROM expense_categories WHERE branch_id = ? AND id = 1', [b.id]))!.name,
    ).toBe('Rent');
    expect((await state(b.id)).restore_state).toBe('needed');

    // pulling and the ping still work (so it can say why), and the ping says what to do; control and status are refused too
    const p = await ping(token, B);
    expect(p.status).toBe(200);
    expect(p.body.restore).toBe('needed');
    expect((await hq.http.post(`${api}/sync/status`).set(withInstance(token, B)).send({})).status).toBe(409);
    expect((await hq.http.post(`${api}/sync/control`).set(withInstance(token, B)).send({ days: [] })).status).toBeGreaterThanOrEqual(400);
    // and it stays refused, even when the original database speaks again (HQ cannot tell which one is real: an admin decides)
    expect((await facts(token, A, [category(2, 'Phone')])).status).toBe(409);
  });

  it('a different database for a branch with NOTHING recorded is simply adopted (there is no history to lose)', async () => {
    const b = await makeBranch('GUARD4');
    const token = (await enrol(b.code, A)).body.token as string;
    expect((await facts(token, B, [category(1, 'Rent')])).status).toBe(200);
    expect((await state(b.id)).instance_id).toBe(B); // adopted: HQ now knows the database that is talking to it
    expect((await state(b.id)).restore_state).toBeNull();
  });

  it('a new code for the SAME database (a token that was lost) needs no restore', async () => {
    const b = await makeBranch('GUARD5');
    const token = (await enrol(b.code, A)).body.token as string;
    await facts(token, A, [category(1, 'Rent')]);
    const again = await hq.http.post(`${api}/branches/${b.id}/enrol-code`).set(adminAuth).send({});
    const done = await enrol(again.body.enrolCode, A);
    expect(done.status).toBe(200);
    expect(done.body.restore).toBeNull();
    expect((await facts(done.body.token, A, [category(2, 'Phone')])).status).toBe(200);
  });

  it('a new code for a fresh install (no replace) is enrolled but REFUSED its facts', async () => {
    const b = await makeBranch('GUARD6');
    const token = (await enrol(b.code, A)).body.token as string;
    await facts(token, A, [category(1, 'Rent'), history()]);
    const again = await hq.http.post(`${api}/branches/${b.id}/enrol-code`).set(adminAuth).send({});
    const fresh = await enrol(again.body.enrolCode, C);
    expect(fresh.status).toBe(200);
    expect(fresh.body.restore).toBe('needed');
    expect((await facts(fresh.body.token, C, [category(1, 'OVERWRITTEN')])).status).toBe(409);
    expect(
      (await hq.app.database.one<{ name: string }>('SELECT name FROM expense_categories WHERE branch_id = ? AND id = 1', [b.id]))!.name,
    ).toBe('Rent');
  });
});

describe("replacing a branch's server (US-restore-replace)", () => {
  it('only an admin may replace; a branch that never connected cannot be replaced; the old token stops at once', async () => {
    const b = await makeBranch('REPL1');
    expect((await hq.http.post(`${api}/branches/${b.id}/replace`).send({})).status).toBe(401);
    expect((await hq.http.post(`${api}/branches/${b.id}/replace`).set(adminAuth).send({})).body.code).toBe('BRANCH_NEVER_CONNECTED');
    const token = (await enrol(b.code, A)).body.token as string;
    const rep = await hq.http.post(`${api}/branches/${b.id}/replace`).set(adminAuth).send({});
    expect(rep.status).toBe(200);
    expect(rep.body.enrolCode).toMatch(/\S{8,}/);
    expect((await ping(token, A)).status).toBe(401); // the old server is cut off
    expect(await state(b.id)).toEqual({ restore_state: 'pending', instance_id: null });
  });

  it('the replacement code is adopted by the NEW database, which is then to be restored; its facts are refused meanwhile', async () => {
    const b = await makeBranch('REPL2');
    const old = (await enrol(b.code, A)).body.token as string;
    await facts(old, A, [category(1, 'Rent'), category(2, 'Phone')]);
    const code = (await hq.http.post(`${api}/branches/${b.id}/replace`).set(adminAuth).send({})).body.enrolCode as string;
    const done = await enrol(code, B);
    expect(done.status).toBe(200);
    expect(done.body.restore).toBe('pending');
    expect((await state(b.id)).instance_id).toBe(B);
    expect((await facts(done.body.token, B, [category(1, 'OVERWRITTEN')])).status).toBe(409);
    expect(await count('SELECT COUNT(*) AS n FROM expense_categories WHERE branch_id = ?', [b.id])).toBe(2);
  });

  it('is audited without a code or a token', async () => {
    const rows = await hq.app.database.all<{ action: string; detail_json: string | null }>('SELECT action, detail_json FROM hq_audit');
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['branch.replace', 'branch.instance-changed']));
    expect(JSON.stringify(rows)).not.toMatch(/[A-Za-z0-9_-]{30,}/);
  });
});

describe('HQ gives a replaced branch its own history back (US-restore-rows)', () => {
  let b: { id: number; code: string };
  let token = '';
  const plan = () => hq.http.get(`${api}/sync/restore/plan`).set(withInstance(token, B));
  const rows = (tbl: string, after = 0, limit = 500) =>
    hq.http.get(`${api}/sync/restore/rows?tbl=${tbl}&after=${after}&limit=${limit}`).set(withInstance(token, B));

  beforeAll(async () => {
    b = await makeBranch('ROWS1');
    const old = (await enrol(b.code, A)).body.token as string;
    await facts(old, A, [category(1, 'Rent'), category(2, 'Phone'), category(3, 'Water'), category(4, 'Fuel')]);
    // a sale made by user 7 in warehouse 3 (HQ holds no account and no warehouse for them)
    await facts(old, A, [
      {
        tbl: 'stock_movements',
        pk: 1,
        op: 'u',
        row: {
          id: 1,
          product_id: 5,
          warehouse_id: 3,
          qty_milli_delta: -1000,
          reason: 'sale',
          ref_type: 'sale',
          ref_id: 1,
          user_id: 7,
          note: null,
          created_at: '2026-11-28T10:00:00.000Z',
        },
      },
    ]).then((r) => expect(r.status, JSON.stringify(r.body)).toBe(200));
    const code = (await hq.http.post(`${api}/branches/${b.id}/replace`).set(adminAuth).send({})).body.enrolCode as string;
    token = (await enrol(code, B)).body.token as string;
  });

  it('the plan says what there is, and which users and warehouses the rows point at', async () => {
    const p = await plan();
    expect(p.status).toBe(200);
    expect(p.body.tables.map((t: { tbl: string }) => t.tbl)).toEqual([...RESTORE_ORDER]);
    expect(p.body.tables.find((t: { tbl: string }) => t.tbl === 'expense_categories')).toEqual({
      tbl: 'expense_categories',
      count: 4,
      maxPk: 4,
    });
    expect(p.body.userIds).toEqual([7]);
    expect(p.body.warehouseIds).toEqual([3]);
  });

  it("rows come in id order a page at a time, resumable from the last id, and only this branch's own", async () => {
    const other = await makeBranch('ROWS2');
    const otherToken = (await enrol(other.code, A)).body.token as string;
    await facts(otherToken, A, [category(1, 'NOT YOURS')]);

    const first = await rows('expense_categories', 0, 3);
    expect(first.status).toBe(200);
    expect(first.body.rows.map((r: { id: number }) => r.id)).toEqual([1, 2, 3]);
    expect(first.body).toMatchObject({ next: 3, more: true });
    const second = await rows('expense_categories', first.body.next, 3);
    expect(second.body.rows.map((r: { id: number; name: string }) => r.name)).toEqual(['Fuel']);
    expect(second.body.more).toBe(false);
    expect(JSON.stringify([first.body, second.body])).not.toContain('NOT YOURS');
    // a table HQ does not restore, and a table name that is not one
    expect((await rows('hq_users')).status).toBe(422);
    expect((await rows('branches')).status).toBe(422);
  });

  it('the restore routes answer only while a restore is under way, and not to a branch that is not being restored', async () => {
    const calm = await makeBranch('ROWS3');
    const calmToken = (await enrol(calm.code, A)).body.token as string;
    for (const path of ['/sync/restore/plan', '/sync/restore/rows?tbl=sales']) {
      const res = await hq.http.get(`${api}${path}`).set(withInstance(calmToken, A));
      expect([res.status, res.body.code]).toEqual([409, 'NO_RESTORE_PENDING']);
    }
    expect((await hq.http.post(`${api}/sync/restore/start`).set(withInstance(calmToken, A)).send({})).status).toBe(409);
    // and never without a branch token
    expect((await hq.http.get(`${api}/sync/restore/plan`)).status).toBe(401);
    expect((await hq.http.get(`${api}/sync/restore/rows?tbl=sales`).set(adminAuth)).status).toBe(401);
  });

  it("the restore is closed only when EVERY table's fingerprint equals HQ's, and facts are accepted again after that", async () => {
    expect((await hq.http.post(`${api}/sync/restore/complete`).set(withInstance(token, B)).send({ digests: {} })).body.code).toBe(
      'RESTORE_NOT_STARTED',
    );
    expect((await hq.http.post(`${api}/sync/restore/start`).set(withInstance(token, B)).send({})).status).toBe(200);
    expect((await hq.http.post(`${api}/sync/restore/start`).set(withInstance(token, B)).send({})).status).toBe(200); // saying it again changes nothing
    expect((await state(b.id)).restore_state).toBe('running');

    // the branch's own fingerprints: all tables empty except the categories and the movement, as it put them back
    const digests: Record<string, Digest> = {};
    for (const name of RESTORE_ORDER) digests[name] = digestRows(syncTable(name)!, []);
    const wrong = await hq.http.post(`${api}/sync/restore/complete`).set(withInstance(token, B)).send({ digests });
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('RESTORE_MISMATCH');
    expect(wrong.body.tables).toEqual(expect.arrayContaining(['expense_categories', 'stock_movements']));
    expect((await state(b.id)).restore_state).toBe('running'); // nothing changed
    expect((await facts(token, B, [category(9, 'Nope')])).status).toBe(409);

    // the real fingerprints (from the rows HQ itself serves) close it
    for (const name of RESTORE_ORDER) {
      const served = (await rows(name)).body.rows as Record<string, number | string | null>[];
      digests[name] = digestRows(syncTable(name)!, served);
    }
    const right = await hq.http.post(`${api}/sync/restore/complete`).set(withInstance(token, B)).send({ digests });
    expect(right.status, JSON.stringify(right.body)).toBe(200);
    expect((await state(b.id)).restore_state).toBeNull();
    expect((await facts(token, B, [category(9, 'Gas')])).status).toBe(200); // the branch is itself again
    expect((await plan()).body.code).toBe('NO_RESTORE_PENDING'); // and nothing more is given out
  });
});
