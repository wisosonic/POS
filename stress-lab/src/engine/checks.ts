import Database from 'better-sqlite3';
import type { BranchHandle, Chain } from './chain';
import { call, pick } from './http';

// The money must add up (docs/20 §3). For every branch database, read-only, the same questions the load test and the generated shop ask; then, through the programs' own
// doors, whether HQ holds exactly what every branch holds. A check names what was asked and what was found; any failure fails the run.

export type Check = { scope: string; name: string; ok: boolean; detail: string };

/** The database of one branch, opened read-only (WAL lets this read while the server runs; after the run the server is idle anyway). */
export function checkBranchDatabase(b: BranchHandle, confirmedSales: number, failedSales: number): Check[] {
  const scope = b.code;
  const out: Check[] = [];
  const check = (name: string, ok: boolean, detail: string) => out.push({ scope, name, ok, detail });
  const db = new Database(b.dbPath, { readonly: true, fileMustExist: true });
  const n = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
  try {
    check('database integrity', db.pragma('integrity_check', { simple: true }) === 'ok', 'PRAGMA integrity_check');
    check('no broken references', (db.pragma('foreign_key_check') as unknown[]).length === 0, 'PRAGMA foreign_key_check');

    if (b.kind === 'sale') {
      const stored = n('SELECT count(*) AS n FROM sales');
      // A sale the branch confirmed must be there. One MORE than confirmed is possible only when some requests ended without an answer (the sale was made, the answer was lost).
      check(
        'every sale the branch confirmed is in its database',
        stored >= confirmedSales,
        `${confirmedSales} confirmed, ${stored} stored`,
      );
      check(
        'no sale in the database that nobody asked for',
        stored <= confirmedSales + failedSales,
        `${stored} stored, ${confirmedSales} confirmed, ${failedSales} requests without a good answer`,
      );
      const dup = n('SELECT count(*) - count(DISTINCT ref) AS n FROM sales');
      check('no two sales share a receipt number', dup === 0, `${dup} duplicates`);
      const dupClient = n(`SELECT count(*) - count(DISTINCT client_sale_id) AS n FROM sales WHERE client_sale_id IS NOT NULL`);
      check('no sale was recorded twice', dupClient === 0, `${dupClient} repeated sale ids`);
      const badPaid = n(`SELECT count(*) AS n FROM sales WHERE status <> 'void' AND paid_lbp + rest_lbp <> total_lbp`);
      check('every sale: paid + still owed = total', badPaid === 0, `${badPaid} sales differ`);
      const badBalances = n(
        `SELECT count(*) AS n FROM customers c WHERE c.balance_lbp <> COALESCE((SELECT SUM(s.rest_lbp) FROM sales s WHERE s.customer_id = c.id AND s.status <> 'void'), 0)`,
      );
      check('every customer’s balance equals what their open sales add up to', badBalances === 0, `${badBalances} customers differ`);
    }
    const badStock = n(
      `SELECT count(*) AS n FROM products p WHERE COALESCE((SELECT SUM(l.qty_milli) FROM stock_levels l WHERE l.product_id = p.id), 0)
                                               <> COALESCE((SELECT SUM(m.qty_milli_delta) FROM stock_movements m WHERE m.product_id = p.id), 0)`,
    );
    check('every product’s stock equals the sum of its movements', badStock === 0, `${badStock} products differ`);
  } finally {
    db.close();
  }
  return out;
}

/** HQ against one branch: the branch asks HQ for a fingerprint of every synced table and compares it with its own. */
export async function checkHqAgainst(b: BranchHandle): Promise<Check[]> {
  const r = await call(b.url, 'GET', '/api/v1/sync/verify', { token: await b.admin.token(), timeoutMs: 180_000 });
  if (r.status !== 200)
    return [
      {
        scope: b.code,
        name: 'HQ holds exactly what this branch holds',
        ok: false,
        detail: `the comparison could not be made (${r.status}) ${r.text.slice(0, 160)}`,
      },
    ];
  const inSync = pick<boolean>(r.json, 'inSync') === true;
  const tables = pick<{ table: string; match?: boolean; inSync?: boolean }[]>(r.json, 'tables') ?? [];
  const differing = tables.filter((t) => t.match === false || t.inSync === false).map((t) => t.table);
  return [
    {
      scope: b.code,
      name: 'HQ holds exactly what this branch holds',
      ok: inSync,
      detail: inSync
        ? `${tables.length} tables compared by fingerprint`
        : `${differing.length ? `differing: ${differing.join(', ')}` : 'not in sync'}${pick<number>(r.json, 'pending') ? `, ${pick<number>(r.json, 'pending')} records still waiting` : ''}`,
    },
  ];
}

/** What HQ's own watch says about every branch after the run: anything it would show the owner as a problem. */
export async function checkHqMonitoring(chain: Chain): Promise<Check[]> {
  const r = await call(chain.hq.url, 'GET', '/api/v1/monitoring/branches', { token: await chain.hq.staff.token() });
  const rows = pick<{ code: string; problems: string[] }[]>(r.json, 'branches') ?? [];
  return chain.branches.map((b) => {
    const problems = rows.find((x) => x.code === b.code)?.problems ?? ['MISSING'];
    return {
      scope: b.code,
      name: 'HQ’s monitoring sees no problem with this branch',
      ok: problems.length === 0,
      detail: problems.length ? problems.join(', ') : 'none',
    };
  });
}

/** The owner's live board (docs/21): every branch has a fresh status report, and a shop's report agrees with how many tills the lab started. */
export async function checkHqBoard(chain: Chain): Promise<Check[]> {
  const r = await call(chain.hq.url, 'GET', '/api/v1/monitoring/activity', { token: await chain.hq.staff.token() });
  const rows =
    pick<
      { code: string; reportState: string; report: { tillsSummary: { tills: number }; tills: { code: string; state: string }[] } | null }[]
    >(r.json, 'data') ?? [];
  return chain.branches.flatMap((b) => {
    const row = rows.find((x) => x.code === b.code);
    const out: Check[] = [
      {
        scope: b.code,
        name: 'HQ’s live board has a fresh status report from this branch',
        ok: row?.reportState === 'fresh',
        detail: row ? `report ${row.reportState}` : 'branch missing from the board',
      },
    ];
    if (b.kind === 'sale') {
      const seen = row?.report?.tillsSummary.tills;
      out.push({
        scope: b.code,
        name: 'The board shows all of this branch’s tills',
        ok: seen === b.tills.length,
        detail: `${seen ?? 'none'} shown, ${b.tills.length} started (${(row?.report?.tills ?? []).map((x) => `${x.code} ${x.state}`).join(', ')})`,
      });
    }
    return out;
  });
}
