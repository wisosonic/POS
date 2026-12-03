import type { Queryable } from '@pos/core/adapter';
import { sha256 } from '@pos/core/credentials';
import { AppError, E } from '@pos/core/errors';
import { insertBranch, hqAudit, type Branch, type BranchKind } from './service';

// A branch asks to join the chain (docs/12 §26). The branch's setup wizard calls the two open doors (`create`, `status`, `cancel`), an HQ admin
// accepts or declines on the Branches page. The branch makes a secret and sends it; HQ keeps only its hash. Accepting makes that hash the new
// branch's token hash, so the secret the branch already holds IS its sync token (nothing secret travels from HQ), and a lost answer is harmless.
// This is an open door on the internet, so it is bounded: a few pending requests in all and per address, short fields, and old ones expire.

/** At most this many requests wait at once, and this many per sender address: a flood cannot bury a real request or fill the table. */
export const MAX_PENDING = 20;
export const MAX_PENDING_PER_ADDRESS = 3;
/** A request nobody answered goes stale after this long (the branch asks again). */
export const REQUEST_DAYS = 14;

const nowIso = () => new Date().toISOString();

type RequestRow = {
  id: number;
  secret_hash: string;
  name: string;
  kind_wanted: BranchKind;
  code_wanted: string | null;
  note: string | null;
  from_addr: string | null;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decline_reason: string | null;
  branch_id: number | null;
};

export type JoinRequest = {
  id: number;
  name: string;
  kind: BranchKind;
  codeWanted: string | null;
  note: string | null;
  fromAddress: string | null;
  status: RequestRow['status'];
  createdAt: string;
  decidedAt: string | null;
  declineReason: string | null;
  branchCode: string | null;
};

/** What a branch is told about its own request: never anything about other requests. */
export type RequestAnswer =
  | { status: 'pending' }
  | { status: 'declined'; reason: string | null }
  | { status: 'cancelled' | 'expired' }
  | { status: 'accepted'; branch: Branch };

/** Mark requests nobody answered for REQUEST_DAYS as expired. Cheap, and called wherever requests are read or added. */
async function expireOld(q: Queryable): Promise<void> {
  const before = new Date(Date.now() - REQUEST_DAYS * 86_400_000).toISOString();
  await q.run(`UPDATE branch_requests SET status = 'expired', decided_at = ? WHERE status = 'pending' AND created_at < ?`, [
    nowIso(),
    before,
  ]);
}

export async function createRequest(
  q: Queryable,
  input: { secret: string; name: string; kind: BranchKind; codeWanted?: string; note?: string; fromAddress?: string },
): Promise<{ id: number }> {
  await expireOld(q);
  const total = (await q.one<{ n: number }>(`SELECT COUNT(*) AS n FROM branch_requests WHERE status = 'pending'`))!.n;
  if (total >= MAX_PENDING)
    throw new AppError(429, 'REQUESTS_FULL', 'HQ has too many branch requests waiting. Try again later, or ask HQ for a one-time code.');
  if (input.fromAddress) {
    const mine = (await q.one<{ n: number }>(`SELECT COUNT(*) AS n FROM branch_requests WHERE status = 'pending' AND from_addr = ?`, [
      input.fromAddress,
    ]))!.n;
    if (mine >= MAX_PENDING_PER_ADDRESS)
      throw new AppError(429, 'REQUESTS_FULL', 'This address already has requests waiting. Cancel one, or wait for HQ to answer.');
  }
  const hash = sha256(input.secret);
  if (
    (await q.one('SELECT 1 FROM branch_requests WHERE secret_hash = ?', [hash])) ||
    (await q.one('SELECT 1 FROM branches WHERE token_hash = ?', [hash]))
  )
    throw E.conflict('REQUEST_EXISTS', 'That request was already made.');
  const row = await q.one<{ id: number }>(
    `INSERT INTO branch_requests (secret_hash, name, kind_wanted, code_wanted, note, from_addr, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [hash, input.name, input.kind, input.codeWanted?.toUpperCase() ?? null, input.note ?? null, input.fromAddress ?? null, nowIso()],
  );
  await hqAudit(q, 'branch.request', 'branch_request', row!.id, { name: input.name, kind: input.kind });
  return { id: row!.id };
}

/** The same answer for a wrong id and a wrong secret, so nobody can find out which requests exist. */
const unknown = () => new AppError(404, 'REQUEST_UNKNOWN', 'HQ does not know that request. Ask again.');

async function ownRequest(q: Queryable, id: number, secret: string): Promise<RequestRow> {
  const row = await q.one<RequestRow>('SELECT * FROM branch_requests WHERE id = ? AND secret_hash = ?', [id, sha256(secret)]);
  if (!row) throw unknown();
  return row;
}

/** The branch asks how its request is doing. Safe to repeat: accepted answers carry no secret, only who the branch now is. */
export async function requestStatus(q: Queryable, id: number, secret: string): Promise<RequestAnswer> {
  await expireOld(q);
  const row = await ownRequest(q, id, secret);
  if (row.status === 'accepted') {
    const b = await q.one<{ id: number; code: string; name: string; kind: BranchKind }>(
      'SELECT id, code, name, kind FROM branches WHERE id = ?',
      [row.branch_id],
    );
    if (!b) throw unknown();
    return { status: 'accepted', branch: { id: b.id, code: b.code, name: b.name, kind: b.kind } };
  }
  if (row.status === 'declined') return { status: 'declined', reason: row.decline_reason };
  if (row.status === 'pending') return { status: 'pending' };
  return { status: row.status };
}

export async function cancelRequest(q: Queryable, id: number, secret: string): Promise<void> {
  const row = await ownRequest(q, id, secret);
  if (row.status !== 'pending') return; // already decided: nothing to cancel
  await q.run(`UPDATE branch_requests SET status = 'cancelled', decided_at = ? WHERE id = ?`, [nowIso(), id]);
  await hqAudit(q, 'branch.request-cancel', 'branch_request', id);
}

export async function listRequests(q: Queryable): Promise<JoinRequest[]> {
  await expireOld(q);
  const rows = await q.all<RequestRow & { branch_code: string | null }>(
    `SELECT r.*, b.code AS branch_code FROM branch_requests r LEFT JOIN branches b ON b.id = r.branch_id
     ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.id DESC LIMIT 100`,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind_wanted,
    codeWanted: r.code_wanted,
    note: r.note,
    fromAddress: r.from_addr,
    status: r.status,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    declineReason: r.decline_reason,
    branchCode: r.branch_code,
  }));
}

/** An admin accepts: the branch is created (code, name and kind as the admin confirms them) and connected with the secret the branch holds. */
export async function acceptRequest(q: Queryable, id: number, input: { code: string; name: string; kind: BranchKind }): Promise<Branch> {
  await expireOld(q);
  const row = await q.one<RequestRow>('SELECT * FROM branch_requests WHERE id = ?', [id]);
  if (!row) throw E.notFound('Request');
  if (row.status !== 'pending') throw E.conflict('REQUEST_NOT_PENDING', `This request is already ${row.status}.`);
  const branch = await insertBranch(q, { ...input, tokenHash: row.secret_hash });
  await q.run(
    `UPDATE branch_requests SET status = 'accepted', decided_at = ?, decided_by = (SELECT actor FROM hq_context WHERE id = 1), branch_id = ? WHERE id = ?`,
    [nowIso(), branch.id, id],
  );
  await hqAudit(q, 'branch.request-accept', 'branch_request', id, { branchId: branch.id, code: branch.code, kind: branch.kind });
  return branch;
}

export async function declineRequest(q: Queryable, id: number, reason: string | null): Promise<void> {
  await expireOld(q);
  const row = await q.one<RequestRow>('SELECT * FROM branch_requests WHERE id = ?', [id]);
  if (!row) throw E.notFound('Request');
  if (row.status !== 'pending') throw E.conflict('REQUEST_NOT_PENDING', `This request is already ${row.status}.`);
  await q.run(
    `UPDATE branch_requests SET status = 'declined', decided_at = ?, decided_by = (SELECT actor FROM hq_context WHERE id = 1), decline_reason = ? WHERE id = ?`,
    [nowIso(), reason, id],
  );
  await hqAudit(q, 'branch.request-decline', 'branch_request', id);
}
