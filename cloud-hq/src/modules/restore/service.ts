import type { Database, Queryable } from '@pos/core/adapter';
import { AppError } from '@pos/core/errors';
import { RESTORE_ORDER, SYNC_TABLES, syncTable, userColumns, warehouseColumns, type Digest, type FactRow } from '@pos/core/sync';
import { hqAudit, type RestoreState } from '../branches/service';
import { tableDigest } from '../facts/service';

// Giving a replaced branch its history back (docs/24-restore-from-hq.md). Everything here answers about ONE branch, the one whose token made the call
// (never a parameter), and only while an admin has replaced its server (`pending`) or the restore is running. The rows are HQ's mirror of what the
// branch recorded: the same columns, read in id order a page at a time, so the branch can ask again from the last id after a stop.

export const RESTORE_PAGE = 500;
const nowIso = () => new Date().toISOString();

export type RestorePlan = {
  tables: { tbl: string; count: number; maxPk: number }[];
  /** The ids the rows point at that HQ holds no account for: the branch makes an inactive placeholder for each, so history keeps its numbers. */
  userIds: number[];
  warehouseIds: number[];
};

async function requireRestore(q: Queryable, branchId: number): Promise<RestoreState> {
  const row = await q.one<{ restore_state: RestoreState | null }>('SELECT restore_state FROM branches WHERE id = ?', [branchId]);
  if (row?.restore_state !== 'pending' && row?.restore_state !== 'running')
    throw new AppError(
      409,
      'NO_RESTORE_PENDING',
      'No restore is pending for this branch. An HQ admin has to replace its server first (Branches).',
    );
  return row.restore_state;
}

/** What there is to restore: per table how many rows and the highest id, and which users and warehouses the rows refer to. */
export async function restorePlan(q: Queryable, branchId: number): Promise<RestorePlan> {
  await requireRestore(q, branchId);
  const tables: RestorePlan['tables'] = [];
  const users = new Set<number>();
  const warehouses = new Set<number>();
  for (const name of RESTORE_ORDER) {
    const table = syncTable(name)!;
    const c = await q.one<{ n: number; m: number }>(
      `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS m FROM ${table.name} WHERE branch_id = ?`,
      [branchId],
    );
    tables.push({ tbl: name, count: c!.n, maxPk: c!.m });
    if (c!.n === 0) continue;
    for (const col of userColumns(table)) {
      for (const r of await q.all<{ v: number }>(
        `SELECT DISTINCT ${col} AS v FROM ${table.name} WHERE branch_id = ? AND ${col} IS NOT NULL`,
        [branchId],
      ))
        users.add(r.v);
    }
    for (const col of warehouseColumns(table)) {
      for (const r of await q.all<{ v: number }>(
        `SELECT DISTINCT ${col} AS v FROM ${table.name} WHERE branch_id = ? AND ${col} IS NOT NULL`,
        [branchId],
      ))
        warehouses.add(r.v);
    }
  }
  return { tables, userIds: [...users].sort((a, b) => a - b), warehouseIds: [...warehouses].sort((a, b) => a - b) };
}

/** The next page of one table's rows after an id. `next` is the last id returned (ask again from it); `more` says whether there are more. */
export async function restoreRows(
  q: Queryable,
  branchId: number,
  tbl: string,
  after: number,
  limit: number,
): Promise<{ rows: FactRow[]; next: number; more: boolean }> {
  await requireRestore(q, branchId);
  const table = RESTORE_ORDER.includes(tbl) ? syncTable(tbl) : undefined;
  if (!table) throw new AppError(422, 'FACTS_INVALID', `HQ does not restore the table "${tbl}"`);
  const size = Math.min(Math.max(limit, 1), RESTORE_PAGE);
  const rows = await q.all<FactRow>(
    `SELECT ${table.columns.map((c) => c.name).join(', ')} FROM ${table.name} WHERE branch_id = ? AND id > ? ORDER BY id LIMIT ?`,
    [branchId, after, size + 1],
  );
  const page = rows.slice(0, size);
  return { rows: page, next: page.length ? Number(page[page.length - 1]!.id) : after, more: rows.length > size };
}

/** The branch says it is starting: `pending` becomes `running` (saying it again changes nothing). */
export async function startRestore(q: Queryable, branchId: number): Promise<void> {
  const state = await requireRestore(q, branchId);
  if (state === 'pending') {
    await q.run(`UPDATE branches SET restore_state = 'running', restore_at = ? WHERE id = ?`, [nowIso(), branchId]);
    await hqAudit(q, 'branch.restore-start', 'branch', branchId);
  }
}

/**
 * The branch says it has put everything back and sends its own fingerprint of every table. HQ compares each with its mirror's (the same comparison as the
 * daily control): only when ALL agree does the restore end and HQ accept the branch's facts again. Otherwise nothing changes and the answer names the tables.
 */
export async function completeRestore(db: Database, branchId: number, digests: Record<string, Digest>): Promise<void> {
  const state = await requireRestore(db, branchId);
  if (state !== 'running') throw new AppError(409, 'RESTORE_NOT_STARTED', 'The restore has not started.');
  // The fingerprints are worked out BEFORE the transaction, a page at a time, so the rest of HQ keeps answering meanwhile.
  const differ: string[] = [];
  for (const table of SYNC_TABLES) {
    const mine = await tableDigest(db, branchId, table.name);
    const theirs = digests[table.name];
    if (!theirs || theirs.count !== mine.count || theirs.maxPk !== mine.maxPk || theirs.checksum !== mine.checksum) differ.push(table.name);
  }
  if (differ.length > 0)
    throw new AppError(422, 'RESTORE_MISMATCH', `What the branch holds does not match HQ in: ${differ.join(', ')}.`, { tables: differ });
  await db.tx(async (tx) => {
    if ((await requireRestore(tx, branchId)) !== 'running') throw new AppError(409, 'RESTORE_NOT_STARTED', 'The restore has not started.');
    await tx.run('UPDATE branches SET restore_state = NULL, restore_at = ? WHERE id = ?', [nowIso(), branchId]);
    await hqAudit(tx, 'branch.restore-done', 'branch', branchId);
  });
}
