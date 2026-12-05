import type { Queryable } from '@pos/core/adapter';
import { AppError } from '@pos/core/errors';
import { relayShipments } from './relay';
import { processPoReceipts } from '../purchasing/service';
import { applyFulfilment } from '../market/service';
import { processResults, routeNewRequests } from './routing';
import { indexCustomers } from '../customers/service';
import { placeUnplaced, registerChainPayments, settleResults } from '../customers/chain';
import {
  digestRows,
  downTable,
  MAX_BATCH_ROWS,
  MAX_CHANGES_PAGE,
  syncTable,
  validateRow,
  type Change,
  type Digest,
  type Fact,
  type FactRow,
  type SyncTable,
} from '@pos/core/sync';

// What branches send up (docs/12-sync-and-hq.md §3-4). HQ stores each row exactly as the branch reports it, keyed by (branch, id). A message is
// an UPSERT (or a delete), so receiving the same one twice, or in a repeated batch after a lost answer, changes nothing. A whole batch is applied
// in ONE transaction: it is all stored or none of it is, and a batch with one bad row is refused whole, so a version mismatch between a
// branch and HQ is loud and visible, not a silent loss of data. The branch id always comes from the branch's token, never from the body.

const nowIso = () => new Date().toISOString();

// Table and column names are built from the fixed list in packages/core/src/sync.ts, never from anything a branch sends.
const upsertSql = (t: SyncTable): string => {
  const cols = t.columns.map((c) => c.name);
  const updates = [...cols.filter((c) => c !== 'id'), 'hq_received_at'].map((c) => `${c} = excluded.${c}`).join(', ');
  return `INSERT INTO ${t.name} (branch_id, ${cols.join(', ')}, hq_received_at) VALUES (?, ${cols.map(() => '?').join(', ')}, ?)
          ON CONFLICT (branch_id, id) DO UPDATE SET ${updates}`;
};

/** Check the whole batch before touching the database. Throws `FACTS_INVALID` naming the first problem. */
export function checkBatch(facts: Fact[]): void {
  if (facts.length > MAX_BATCH_ROWS)
    throw new AppError(422, 'FACTS_INVALID', `A batch holds at most ${MAX_BATCH_ROWS} rows (got ${facts.length})`);
  facts.forEach((f, i) => {
    const where = `Row ${i + 1} (${f.tbl} ${f.pk})`;
    const table = syncTable(f.tbl);
    if (!table) throw new AppError(422, 'FACTS_INVALID', `${where}: HQ does not take the table "${f.tbl}"`);
    if (!Number.isSafeInteger(f.pk) || f.pk < 1)
      throw new AppError(422, 'FACTS_INVALID', `${where}: the id must be a positive whole number`);
    if (f.op === 'd') return;
    const problem = validateRow(table, f.row);
    if (problem) throw new AppError(422, 'FACTS_INVALID', `${where}: ${problem}`);
    if (f.row!.id !== f.pk) throw new AppError(422, 'FACTS_INVALID', `${where}: the row's id does not match`);
  });
}

/** Store a batch for one branch. Call it inside a transaction. Returns how many rows it applied. */
export async function applyFacts(q: Queryable, branchId: number, facts: Fact[]): Promise<number> {
  checkBatch(facts);
  const received = nowIso();
  for (const f of facts) {
    const table = syncTable(f.tbl)!;
    if (f.op === 'd') {
      await q.run(`DELETE FROM ${table.name} WHERE branch_id = ? AND id = ?`, [branchId, f.pk]);
    } else {
      await q.run(upsertSql(table), [branchId, ...table.columns.map((c) => f.row![c.name] ?? null), received]);
    }
  }
  // A customer's phone key says which customers at other branches are the same person (docs/15 §7).
  if (facts.some((f) => f.tbl === 'customers')) await indexCustomers(q, branchId, facts);
  // Paying across branches: leftovers are remembered, answers taken in, and what is unplaced is placed on the person's sales elsewhere (docs/15 §7.2).
  if (facts.some((f) => f.tbl === 'chain_payments')) await registerChainPayments(q, branchId, facts);
  if (facts.some((f) => f.tbl === 'payment_order_results')) await settleResults(q, branchId, facts);
  if (facts.some((f) => ['chain_payments', 'payment_order_results', 'sales', 'customers'].includes(f.tbl))) await placeUnplaced(q);
  // Shipments written by this branch go to their receivers once complete (docs/15 §4).
  if (facts.some((f) => f.tbl === 'shipments' || f.tbl === 'shipment_items')) await relayShipments(q, branchId);
  // Requests from a shop are routed once complete, and a stock branch's answer is taken in (docs/15 §5).
  if (facts.some((f) => f.tbl === 'pick_results' || f.tbl === 'pick_result_items')) await processResults(q, branchId);
  if (facts.some((f) => f.tbl === 'stock_requests' || f.tbl === 'stock_request_items')) await routeNewRequests(q, branchId);
  // A stock branch's receipt against an expected delivery: an order whose every line has arrived closes by itself (docs/15 §6).
  if (facts.some((f) => f.tbl === 'po_receipts' || f.tbl === 'po_receipt_items')) await processPoReceipts(q, branchId);
  // What a shop did with its online orders moves each order along (docs/22 §9).
  if (facts.some((f) => f.tbl === 'order_fulfilment')) await applyFulfilment(q, branchId, facts);
  return facts.length;
}

const DIGEST_PAGE = 2000;
const MOD = 2 ** 48; // the same modulus as `digestRows` (core/sync.ts): the checksum is a sum, so pages can be added together

/**
 * The fingerprint of everything HQ holds of one table for one branch (compare with the branch's own: `digestRows`). Read a page at a time with a
 * turn given back to the event loop between pages, so a big table never holds up every other request (a restore's final check took seconds on a
 * year of sales). Call it OUTSIDE a transaction: the pause would roll one back (`TX_YIELDED`).
 */
export async function tableDigest(q: Queryable, branchId: number, tableName: string): Promise<Digest> {
  const table = syncTable(tableName);
  if (!table) throw new AppError(422, 'FACTS_INVALID', `HQ does not take the table "${tableName}"`);
  const cols = table.columns.map((c) => c.name).join(', ');
  let count = 0;
  let maxPk = 0;
  let sum = 0;
  let after = 0;
  for (;;) {
    const rows = await q.all<FactRow>(`SELECT ${cols} FROM ${table.name} WHERE branch_id = ? AND id > ? ORDER BY id LIMIT ?`, [
      branchId,
      after,
      DIGEST_PAGE,
    ]);
    if (rows.length === 0) break;
    const part = digestRows(table, rows);
    count += part.count;
    maxPk = Math.max(maxPk, part.maxPk);
    sum = (sum + parseInt(part.checksum, 16)) % MOD;
    after = Number(rows[rows.length - 1]!.id);
    if (rows.length < DIGEST_PAGE) break;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { count, maxPk, checksum: sum.toString(16).padStart(12, '0') };
}

// ------------------------------------------------------------------ going down: what HQ owns (docs/12 §5, §15)

/**
 * The next page of HQ's change log after `cursor`, as it is for ONE branch: the lines meant for every branch and the ones meant for this
 * branch only (a price override), each with the row as it is NOW (a row deleted since goes out as a deletion). A product's price is the
 * branch's own override if it has one, else the base price (docs/12 §20). `next` is the last line of THIS branch's view, so another
 * branch's overrides never move it and never make it ask again.
 */
export async function changesAfter(
  q: Queryable,
  branchId: number,
  cursor: number,
  limit: number,
): Promise<{ changes: Change[]; next: number; more: boolean }> {
  const size = Math.min(Math.max(limit, 1), MAX_CHANGES_PAGE);
  const log = await q.all<{ seq: number; tbl: string; pk: number; op: 'u' | 'd' }>(
    'SELECT seq, tbl, pk, op FROM change_log WHERE seq > ? AND (branch_id IS NULL OR branch_id = ?) ORDER BY seq LIMIT ?',
    [cursor, branchId, size + 1],
  );
  const page = log.slice(0, size);
  const changes: Change[] = [];
  for (const e of page) {
    const table = downTable(e.tbl);
    if (!table) continue; // a table this version does not send: skip it, but still move the cursor past it
    let row: FactRow | undefined;
    if (e.op === 'u') {
      // Every column comes from the table itself, except a product's price, which is this branch's own when it has one, and a branch account's
      // `active`, which is off for a branch the account is no longer assigned to (the branch keeps the row: its sales point at it).
      const params: number[] = [];
      const cols = table.columns.map((c) => {
        if (e.tbl === 'products' && c.name === 'price_minor') return 'COALESCE(o.price_minor, t.price_minor) AS price_minor';
        if (e.tbl === 'users' && c.name === 'active') {
          params.push(branchId);
          return 'CASE WHEN t.active = 1 AND EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = t.id AND ub.branch_id = ?) THEN 1 ELSE 0 END AS active';
        }
        return `t.${c.name}`;
      });
      const join = e.tbl === 'products' ? 'LEFT JOIN branch_prices o ON o.product_id = t.id AND o.branch_id = ?' : '';
      if (e.tbl === 'products') params.push(branchId);
      row = await q.one<FactRow>(`SELECT ${cols.join(', ')} FROM ${table.name} t ${join} WHERE t.id = ?`, [...params, e.pk]);
    }
    changes.push(row ? { seq: e.seq, tbl: e.tbl, pk: e.pk, op: 'u', row } : { seq: e.seq, tbl: e.tbl, pk: e.pk, op: 'd' });
  }
  return { changes, next: page.length ? page[page.length - 1]!.seq : cursor, more: log.length > size };
}
