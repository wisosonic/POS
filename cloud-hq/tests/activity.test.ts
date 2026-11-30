import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, branchAuth, startHq, type Hq } from './helpers';

// The owner's live board (docs/21-till-and-branch-activity.md): a branch sends HQ a small status report every few seconds; HQ keeps the latest and shows it with its age, next to
// HQ's own health findings. A branch that stops reporting says so; a till that needs a look makes its branch need a look.
let hq: Hq;
const api = '/api/v1';
const tokens: Record<string, string> = {};
const ids: Record<string, number> = {};

const report = (over: Record<string, unknown> = {}) => ({
  at: new Date().toISOString(),
  version: '1.0.0',
  protocol: 1,
  uptimeSeconds: 3600,
  today: {
    sales: 12,
    totalLbp: 1_800_000,
    voids: 1,
    returns: 2,
    returnedLbp: 100_000,
    lastSaleAt: new Date().toISOString(),
    hourlySales: Array.from({ length: 24 }, (_, h) => (h === 10 ? 12 : 0)),
    hourlyLbp: Array.from({ length: 24 }, (_, h) => (h === 10 ? 1_800_000 : 0)),
  },
  tillsSummary: { tills: 3, online: 2, away: 0, offline: 1, notSetUp: 0, registersOpen: 2, withAlerts: 0 },
  tills: [
    {
      code: 'T1',
      name: 'Till 1',
      state: 'online',
      registerOpen: true,
      openedBy: 'Sara',
      salesToday: 7,
      totalTodayLbp: 1_000_000,
      lastSaleAt: null,
      alerts: [],
    },
    {
      code: 'T2',
      name: 'Till 2',
      state: 'online',
      registerOpen: true,
      openedBy: 'Ali',
      salesToday: 5,
      totalTodayLbp: 800_000,
      lastSaleAt: null,
      alerts: [],
    },
    {
      code: 'T3',
      name: 'Till 3',
      state: 'offline',
      registerOpen: false,
      openedBy: null,
      salesToday: 0,
      totalTodayLbp: 0,
      lastSaleAt: null,
      alerts: [],
    },
  ],
  backup: { configured: true, lastBackupAt: new Date().toISOString(), stale: false, lastOk: true },
  outbox: 0,
  ...over,
});
const send = (code: string, body: unknown = report()) =>
  hq.http
    .post(`${api}/sync/status`)
    .set(branchAuth(tokens[code]!))
    .send(body as object);
const board = async () => (await hq.http.get(`${api}/monitoring/activity`).set(adminAuth)).body;
const row = async (code: string) => (await board()).data.find((b: { code: string }) => b.code === code);
const sql = (text: string, params: (string | number | null)[] = []) => hq.app.database.run(text, params);

beforeAll(async () => {
  hq = await startHq();
  for (const code of ['AA', 'BB', 'CC']) {
    const made = await hq.http
      .post(`${api}/branches`)
      .set(adminAuth)
      .send({ code, name: `Branch ${code}` });
    ids[code] = made.body.branch.id;
    if (code !== 'CC') tokens[code] = (await hq.http.post(`${api}/sync/enrol`).send({ code: made.body.enrolCode })).body.token as string; // CC never connects
  }
});
afterAll(() => hq.close());

describe('US-activity: a branch sends its status', () => {
  it('only a connected branch may; HQ staff, a stranger and a garbage token may not', async () => {
    expect((await send('AA')).status).toBe(200);
    expect((await hq.http.post(`${api}/sync/status`).send(report())).status).toBe(401);
    expect((await hq.http.post(`${api}/sync/status`).set(branchAuth('not-a-token')).send(report())).status).toBe(401);
    expect((await hq.http.post(`${api}/sync/status`).set(adminAuth).send(report())).status).toBe(401); // the admin token is not a branch's
  });

  it('keeps only the latest report of a branch, and the branch is the one the token says', async () => {
    await send('AA', report({ outbox: 5 }));
    await send('AA', report({ outbox: 9 }));
    const rows = await hq.app.database.all<{ branch_id: number }>('SELECT branch_id FROM branch_status');
    expect(rows.filter((r) => r.branch_id === ids.AA)).toHaveLength(1);
    expect((await row('AA')).report.outbox).toBe(9);
    // BB's report cannot be filed under AA, whatever it says about itself
    await send('BB', report({ outbox: 1, branchId: ids.AA, branch_id: ids.AA, code: 'AA' }));
    expect((await row('AA')).report.outbox).toBe(9);
    expect((await row('BB')).report.outbox).toBe(1);
  });

  it('refuses a report that is not what a branch sends, and drops what it does not know', async () => {
    expect((await send('AA', { hello: 'world' })).status).toBe(400);
    expect((await send('AA', report({ today: { sales: -1 } }))).status).toBe(400);
    expect((await send('AA', report({ tills: Array.from({ length: 201 }, () => report().tills[0]) }))).status).toBe(400);
    expect((await send('AA', report({ version: 'x'.repeat(100) }))).status).toBe(400);
    const odd = report({ tills: [{ ...report().tills[0], secretField: 'x', salesToday: 1.5 }] });
    expect((await send('AA', odd)).status).toBe(400); // a till's sales are a whole number
    // a newer branch may send more than this HQ knows: that is fine, and the extra is not kept
    expect((await send('AA', { ...report({ outbox: 2 }), somethingNew: { a: 1 } })).status).toBe(200);
    const stored = await hq.app.database.one<{ body: string }>('SELECT body FROM branch_status WHERE branch_id = ?', [ids.AA!]);
    expect(stored!.body).not.toContain('somethingNew');
  });

  it('HQ staff can read the board; nobody else can', async () => {
    expect((await hq.http.get(`${api}/monitoring/activity`).set(adminAuth)).status).toBe(200);
    expect((await hq.http.get(`${api}/monitoring/activity`)).status).toBe(401);
    expect((await hq.http.get(`${api}/monitoring/activity`).set(branchAuth(tokens.AA!))).status).toBe(401);
    expect((await hq.http.get(`${api}/monitoring/activity/${ids.AA}`).set(adminAuth)).status).toBe(200);
    expect((await hq.http.get(`${api}/monitoring/activity/9999`).set(adminAuth)).status).toBe(404);
    expect((await hq.http.get(`${api}/monitoring/activity/abc`).set(adminAuth)).status).toBe(400);
  });
});

describe('US-activity: the owner’s live board', () => {
  it('a branch that never connected says so, and one that reports is fresh with its figures', async () => {
    await send('AA');
    const b = await board();
    expect(b.data.map((x: { code: string }) => x.code)).toEqual(['AA', 'BB', 'CC']);
    expect((await row('CC')).status).toBe('neverConnected');
    const a = await row('AA');
    expect(a.reportState).toBe('fresh');
    expect(a.report.ageSeconds).toBeLessThan(5);
    expect(a.report.tills).toHaveLength(3);
    expect(a.report.today).toMatchObject({ sales: 12, totalLbp: 1_800_000 });
  });

  it('a connected branch that has reported nothing yet is not accused of anything it cannot be blamed for', async () => {
    await sql('DELETE FROM branch_status WHERE branch_id = ?', [ids.BB!]);
    const x = await row('BB');
    expect(x.reportState).toBe('none');
    expect(x.report).toBeNull();
    expect(x.reasons).not.toContain('REPORT_STALE');
  });

  it('adds up the chain from the reports that are fresh: tills answering, registers open, sales and takings', async () => {
    await send('AA');
    await send(
      'BB',
      report({
        today: { ...report().today, sales: 8, totalLbp: 400_000 },
        tillsSummary: { tills: 2, online: 2, away: 0, offline: 0, notSetUp: 0, registersOpen: 1, withAlerts: 0 },
      }),
    );
    const s = (await board()).summary;
    expect(s).toMatchObject({
      branches: 3,
      neverConnected: 1,
      reporting: 2,
      tillsOnline: 4,
      tillsTotal: 5,
      registersOpen: 3,
      salesToday: 20,
      totalTodayLbp: 2_200_000,
    });
  });

  it('a report that has gone stale is flagged, and is left out of the totals (old figures are not the day so far)', async () => {
    await send('AA');
    await send('BB');
    const before = (await board()).summary.salesToday;
    await sql(`UPDATE branch_status SET reported_at = ? WHERE branch_id = ?`, [new Date(Date.now() - 5 * 60_000).toISOString(), ids.BB!]);
    const x = await row('BB');
    expect(x.reportState).toBe('stale');
    expect(x.reasons).toContain('REPORT_STALE');
    expect(x.status).toBe('attention');
    expect(x.report.ageSeconds).toBeGreaterThanOrEqual(299);
    expect((await board()).summary.salesToday).toBe(before - 12);
    await send('BB'); // reports again: fine
    expect((await row('BB')).reasons).not.toContain('REPORT_STALE');
  });

  it('a branch HQ has not heard from at all is silent, whatever its last report said', async () => {
    await send('AA');
    await sql(`UPDATE branches SET last_seen_at = ? WHERE id = ?`, [new Date(Date.now() - 60 * 60_000).toISOString(), ids.AA!]);
    const a = await row('AA');
    expect(a.status).toBe('silent');
    expect(a.reasons).toContain('SILENT');
    expect(a.reasons).not.toContain('REPORT_STALE'); // silent explains it
    await sql(`UPDATE branches SET last_seen_at = ? WHERE id = ?`, [new Date().toISOString(), ids.AA!]);
  });

  it('a till that needs a look, or a branch backup that is old or failed, makes the branch need a look, with the reason', async () => {
    await send('BB', report({ tillsSummary: { ...report().tillsSummary, withAlerts: 1 } }));
    expect((await row('BB')).reasons).toContain('TILL_ALERTS');
    expect((await row('BB')).status).toBe('attention');
    await send('BB', report({ backup: { configured: true, lastBackupAt: null, stale: true, lastOk: null } }));
    expect((await row('BB')).reasons).toContain('BRANCH_BACKUP_STALE');
    await send('BB', report({ backup: { configured: true, lastBackupAt: new Date().toISOString(), stale: false, lastOk: false } }));
    expect((await row('BB')).reasons).toContain('BRANCH_BACKUP_FAILED');
    await send('BB', report({ backup: { configured: false, lastBackupAt: null, stale: true, lastOk: null } })); // not set up: HQ's own check says so elsewhere, not a failure here
    expect((await row('BB')).reasons).not.toContain('BRANCH_BACKUP_STALE');
    await send('BB');
    // what the report added is gone: what is left is only HQ's own findings (this branch has never pulled, so HQ says so itself)
    const x = await row('BB');
    expect(x.reasons).toEqual(x.problems);
  });

  it('one branch by itself answers the same as its row in the board', async () => {
    await send('AA');
    const one = (await hq.http.get(`${api}/monitoring/activity/${ids.AA}`).set(adminAuth)).body;
    expect(one.data).toHaveLength(1);
    expect(one.data[0].code).toBe('AA');
    expect(one.summary.branches).toBe(1);
  });

  it('never carries a secret: no token or code is in what HQ hands out', async () => {
    const text = JSON.stringify(await board());
    for (const token of Object.values(tokens)) expect(text).not.toContain(token);
    expect(text).not.toMatch(/token_hash|enrol_hash|password/i);
  });
});
