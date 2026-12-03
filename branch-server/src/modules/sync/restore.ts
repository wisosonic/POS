import { randomBytes } from 'node:crypto';
import { RESTORE_ORDER, SYNC_TABLES, syncTable, validateRow, type Digest, type FactRow, type SyncTable } from '@pos/core/sync';
import { hashPassword } from '../../auth/password';
import type { Database, Queryable } from '../../db/adapter';
import { writeAuditQ } from '../audit/service';
import { hqHeaders } from './hqClient';
import type { Link } from './service';
import { localDigest } from './up';

// Putting a replaced branch's history back from HQ (docs/24-restore-from-hq.md §3). This branch is a FRESH database that connected with a replacement code:
// it must not record or send anything until it holds what HQ holds. Each call of `restoreFromHq` goes as far as it can and never throws; every page of rows is
// written in ONE transaction together with where it got to, so a stop (a power cut, a lost connection) continues instead of starting again.
//   1. it must be a fresh install (else it would mix two histories): the first thing checked
//   2. HQ is told it starts, and says what there is (the plan: rows per table, and which users and warehouses they refer to)
//   3. placeholders for the users and warehouses the history points at (HQ never held their accounts)
//   4. each table's rows, in dependency order, with their ORIGINAL ids, capture off (nothing is queued to go back up)
//   5. the figures that are caches of those rows are rebuilt: stock levels, the number counters
//   6. every foreign key must hold, and the branch's fingerprint of every table must equal HQ's mirror: only then does HQ accept this branch's facts again
//   7. capture starts with everything that was put back marked as already sent, so the next sale is the next id and nothing old goes up again

type Fetch = typeof fetch;
export type RestoreOptions = { fetchImpl?: Fetch; signal?: AbortSignal };
export type RestoreOutcome = { finished: true } | { finished: false; error?: string };

const PAGE = 500;
type Progress = { idx: number; after: number; placeholders: boolean };
type Plan = { tables: { tbl: string; count: number; maxPk: number }[]; userIds: number[]; warehouseIds: number[] };

const nowIso = () => new Date().toISOString();

/** Tables of the history that must be empty for a restore (the walk-in customer, made at install, is the one row allowed). Returns the ones that are not. */
export async function nonEmptyHistory(q: Queryable): Promise<string[]> {
  const used: string[] = [];
  for (const name of RESTORE_ORDER) {
    const n = (await q.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${name}${name === 'customers' ? ' WHERE is_walk_in = 0' : ''}`))!.n;
    if (n > 0) used.push(name);
  }
  return used;
}

async function setState(q: Queryable, state: 'running' | 'failed', error: string | null = null): Promise<void> {
  await q.run('UPDATE sync_control SET restore_state = ?, restore_error = ? WHERE id = 1', [state, error]);
}

async function fail(db: Database, message: string): Promise<RestoreOutcome> {
  await db.tx(async (tx) => {
    await setState(tx, 'failed', message);
    await writeAuditQ(tx, { userId: null, action: 'hq.restore-failed', entity: 'hq', after: { error: message.slice(0, 300) } });
  });
  return { finished: false, error: message };
}

type Reply<T> = { ok: true; body: T } | { ok: false; status: number; code?: string; error: string };

async function call<T>(link: Link, method: 'GET' | 'POST', path: string, body: unknown, opts: RestoreOptions): Promise<Reply<T>> {
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${link.hqUrl}/api/v1${path}`, {
      method,
      headers: hqHeaders(link.token, body === undefined ? {} : { 'Content-Type': 'application/json' }, link.instanceId),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok)
      return {
        ok: false,
        status: res.status,
        code: parsed.code as string | undefined,
        error: (parsed.detail as string | undefined) ?? `HQ answered ${res.status}`,
      };
    return { ok: true, body: parsed as T };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      error: e instanceof Error && e.name === 'TimeoutError' ? 'HQ did not answer in time' : 'Cannot reach HQ',
    };
  }
}

/** The page's INSERT. A customer may already exist (the walk-in, made at install), so customers are upserted; everything else is a plain insert that fails loudly. */
function insertSql(t: SyncTable): string {
  const names = t.columns.map((c) => c.name);
  const base = `INSERT INTO ${t.name} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`;
  if (t.name !== 'customers') return base;
  return `${base} ON CONFLICT (id) DO UPDATE SET ${names
    .filter((n) => n !== 'id')
    .map((n) => `${n} = excluded.${n}`)
    .join(', ')}`;
}

async function placeholders(db: Database, plan: Plan): Promise<void> {
  // One unmatchable password for all of them (a real Argon2id hash of something random nobody holds), made BEFORE the transaction opens.
  const hash = await hashPassword(randomBytes(24).toString('hex'));
  await db.tx(async (tx) => {
    for (const id of plan.userIds)
      await tx.run(
        `INSERT INTO users (id, username, name, role, password_hash, active) VALUES (?, ?, ?, 'cashier', ?, 0) ON CONFLICT DO NOTHING`,
        [id, `former-user-${id}`, `Former user ${id}`, hash],
      );
    for (const id of plan.warehouseIds)
      await tx.run('INSERT INTO warehouses (id, name) VALUES (?, ?) ON CONFLICT DO NOTHING', [id, `Restored warehouse ${id}`]);
  });
}

/** The figures that are caches of the rows just put back. */
async function rebuildDerived(db: Database): Promise<void> {
  await db.tx(async (tx) => {
    await tx.run('DELETE FROM stock_levels');
    await tx.run(
      `INSERT INTO stock_levels (product_id, warehouse_id, qty_milli)
       SELECT product_id, warehouse_id, SUM(qty_milli_delta) FROM stock_movements GROUP BY product_id, warehouse_id`,
    );
    // Receipt numbers go on above the highest one HQ holds (the counters are never lowered).
    const bump = async (name: string, sql: string) =>
      tx.run('UPDATE counters SET value = MAX(value, COALESCE((' + sql + '), 0)) WHERE name = ?', [name]);
    await bump('sale_ref', 'SELECT MAX(ref) FROM sales');
    await bump('return_ref', 'SELECT MAX(ref) FROM returns');
    await bump('purchase_ref', 'SELECT MAX(ref) FROM purchases');
    await bump('service_ref', 'SELECT MAX(CAST(reference AS INTEGER)) FROM service_sales');
  });
}

async function finishLocally(db: Database): Promise<void> {
  await db.tx(async (tx) => {
    await tx.run('DELETE FROM sync_outbox');
    await tx.run('DELETE FROM sync_snapshot');
    // Everything that exists now is what HQ already holds: marked as sent, so it is neither re-sent nor snapshotted, and the NEXT row has the next id.
    for (const t of SYNC_TABLES)
      await tx.run(
        `INSERT INTO sync_snapshot (tbl, upto, next_pk, done) SELECT ?, COALESCE(MAX(id), 0), COALESCE(MAX(id), 0) + 1, 1 FROM ${t.name}`,
        [t.name],
      );
    await tx.run('UPDATE sync_control SET capture = 1, restore_state = NULL, restore_progress = NULL, restore_error = NULL WHERE id = 1');
    await writeAuditQ(tx, { userId: null, action: 'hq.restore-done', entity: 'hq', after: { at: nowIso() } });
  });
}

/**
 * Do as much of the restore as can be done now. Called by the sync loop while this database is `pending` or `running`; safe to call again after any stop.
 * Never throws: a bad connection is an answer (`error`), and the loop tries again.
 */
export async function restoreFromHq(db: Database, link: Link, opts: RestoreOptions = {}): Promise<RestoreOutcome> {
  const ctl = await db.one<{ restore_state: string | null; restore_progress: string | null }>(
    'SELECT restore_state, restore_progress FROM sync_control WHERE id = 1',
  );
  if (ctl?.restore_state !== 'pending' && ctl?.restore_state !== 'running') return { finished: false };
  const starting = ctl.restore_state === 'pending';

  if (starting) {
    const used = await nonEmptyHistory(db);
    if (used.length > 0)
      return fail(
        db,
        `This database already holds records (${used.slice(0, 4).join(', ')}${used.length > 4 ? ', ...' : ''}), so HQ's history cannot be put back into it without mixing two histories. Install a fresh server and replace this branch again.`,
      );
  }

  const start = await call<{ ok: boolean }>(link, 'POST', '/sync/restore/start', {}, opts);
  if (!start.ok) {
    if (start.code === 'NO_RESTORE_PENDING' && starting)
      return fail(db, 'HQ is not expecting a restore for this branch any more. An HQ admin has to replace its server again.');
    if (start.code === 'NO_RESTORE_PENDING') return finishIfHqDone(db, link, opts); // a stop between HQ clearing the restore and this database noting it
    return { finished: false, error: start.error };
  }
  if (starting) await db.tx((tx) => setState(tx, 'running'));

  const planReply = await call<Plan>(link, 'GET', '/sync/restore/plan', undefined, opts);
  if (!planReply.ok) return { finished: false, error: planReply.error };
  const plan = planReply.body;
  const progress: Progress = ctl.restore_progress
    ? (JSON.parse(ctl.restore_progress) as Progress)
    : { idx: 0, after: 0, placeholders: false };

  if (!progress.placeholders) {
    await placeholders(db, plan);
    progress.placeholders = true;
    await db.run('UPDATE sync_control SET restore_progress = ? WHERE id = 1', [JSON.stringify(progress)]);
  }

  while (progress.idx < RESTORE_ORDER.length) {
    if (opts.signal?.aborted) return { finished: false };
    const name = RESTORE_ORDER[progress.idx]!;
    const table = syncTable(name)!;
    const sql = insertSql(table);
    const page = await call<{ rows: FactRow[]; next: number; more: boolean }>(
      link,
      'GET',
      `/sync/restore/rows?tbl=${name}&after=${progress.after}&limit=${PAGE}`,
      undefined,
      opts,
    );
    if (!page.ok) return { finished: false, error: page.error };
    for (const row of page.body.rows) {
      const problem = validateRow(table, row);
      if (problem) return fail(db, `HQ sent a row of ${name} that this branch cannot take: ${problem}`);
    }
    const next: Progress = page.body.more ? { ...progress, after: page.body.next } : { ...progress, idx: progress.idx + 1, after: 0 };
    try {
      await db.tx(async (tx) => {
        for (const row of page.body.rows)
          await tx.run(
            sql,
            table.columns.map((c) => row[c.name] ?? null),
          );
        await tx.run('UPDATE sync_control SET restore_progress = ? WHERE id = 1', [JSON.stringify(next)]);
      });
    } catch (e) {
      return fail(db, `A row of ${name} could not be put back: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
    Object.assign(progress, next);
  }

  await rebuildDerived(db);
  const dangling = await db.all<{ table: string }>('PRAGMA foreign_key_check');
  if (dangling.length > 0)
    return fail(db, `After the restore ${dangling.length} record(s) point at something that is not there (first: ${dangling[0]!.table}).`);

  const digests: Record<string, Digest> = {};
  for (const t of SYNC_TABLES) digests[t.name] = await localDigest(db, t);
  const done = await call<{ ok: boolean }>(link, 'POST', '/sync/restore/complete', { digests }, opts);
  if (!done.ok) {
    if (done.code === 'RESTORE_MISMATCH') return fail(db, done.error);
    if (done.code === 'NO_RESTORE_PENDING') {
      await finishLocally(db); // HQ already has it as done: only this database had not noted it
      return { finished: true };
    }
    return { finished: false, error: done.error };
  }
  await finishLocally(db);
  return { finished: true };
}

/** HQ already ended the restore (the answer to the start call says nothing is pending) but this database is still `running`: note it and go on. */
async function finishIfHqDone(db: Database, link: Link, opts: RestoreOptions): Promise<RestoreOutcome> {
  const digests: Record<string, Digest> = {};
  for (const t of SYNC_TABLES) digests[t.name] = await localDigest(db, t);
  const done = await call<{ ok: boolean }>(link, 'POST', '/sync/restore/complete', { digests }, opts);
  if (done.ok || done.code === 'NO_RESTORE_PENDING') {
    await finishLocally(db);
    return { finished: true };
  }
  return { finished: false, error: done.error };
}
