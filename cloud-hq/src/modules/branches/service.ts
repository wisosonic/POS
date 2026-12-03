import type { Queryable } from '@pos/core/adapter';
import { newOneTimeCode, newToken, normaliseCode, sha256 } from '@pos/core/credentials';
import { AppError, E } from '@pos/core/errors';
import { writeAudit } from '../staff/context';

// Branches at HQ (docs/12-sync-and-hq.md §6). An HQ admin adds a branch and gets a one-time code (valid 30 minutes, works once); the
// branch's server trades it for a long-lived token, which HQ stores only as a hash. Every later call from the branch carries the
// token. Neither the code nor the token is ever written to the audit log, a list or a log line.

export const ENROL_CODE_MINUTES = 30;
/** `last_seen_at` is refreshed at most this often, so a branch that pings every few seconds does not write on every ping. */
const SEEN_EVERY_SECONDS = 10;

const nowIso = () => new Date().toISOString();

type BranchRow = {
  id: number;
  code: string;
  name: string;
  kind: BranchKind;
  active: number;
  token_hash: string | null;
  enrol_hash: string | null;
  enrol_expires_at: string | null;
  enrolled_at: string | null;
  last_seen_at: string | null;
  app_version: string | null;
  sync_protocol: number | null;
  created_at: string;
  instance_id: string | null;
  restore_state: RestoreState | null;
  restore_at: string | null;
};

/** Where a branch stands about replacing its server (docs/24 §3). null = normal. */
export type RestoreState = 'needed' | 'pending' | 'running';

/** A sale branch has tills and sells; a stock branch is a warehouse with no tills (docs/15 §3). */
export type BranchKind = 'sale' | 'stock';

/** What HQ's code needs to know about the branch a request came from. */
export type Branch = { id: number; code: string; name: string; kind: BranchKind };
const toBranch = (r: BranchRow): Branch => ({ id: r.id, code: r.code, name: r.name, kind: r.kind });
/** A branch as the sync routes know it: who it is, and whether its facts are being refused until its history is restored (docs/24). */
export type ResolvedBranch = Branch & { restoreState: RestoreState | null };

/** The shape of an instance id a branch may send (it makes 24 random characters itself). */
export const INSTANCE_ID = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Does HQ hold anything of this branch that an overwrite could destroy? A branch that has recorded nothing yet has no history to protect, so a different
 * database for it is simply adopted.
 */
async function hasHistory(q: Queryable, branchId: number): Promise<boolean> {
  for (const t of ['sales', 'returns', 'stock_movements', 'register_sessions', 'customer_payments', 'purchases', 'expenses']) {
    if (await q.one(`SELECT 1 AS x FROM ${t} WHERE branch_id = ? LIMIT 1`, [branchId])) return true;
  }
  return false;
}

/**
 * Which database is this? (docs/24 §3.) A branch sends the id its database made for itself. The first one HQ hears is kept; a different one means the
 * database is NOT the one HQ has been talking to (a fresh install, or an older backup restored), and its facts would overwrite HQ's history, because HQ
 * stores facts with an upsert by (branch_id, id). So HQ marks the branch `needed` and refuses its facts until an admin replaces the server. After
 * "replace" (`pending`, no id kept) the next database to connect is adopted and restored. A branch that says nothing (older software) is not compared.
 */
async function applyInstance(q: Queryable, row: BranchRow, instance: string | undefined): Promise<RestoreState | null> {
  if (!instance || !INSTANCE_ID.test(instance) || row.instance_id === instance) return row.restore_state;
  if (row.instance_id === null) {
    await q.run('UPDATE branches SET instance_id = ? WHERE id = ?', [instance, row.id]);
    return row.restore_state;
  }
  if (!(await hasHistory(q, row.id))) {
    await q.run('UPDATE branches SET instance_id = ? WHERE id = ?', [instance, row.id]); // nothing to lose: adopt it
    return row.restore_state;
  }
  if (row.restore_state !== 'needed') {
    await q.run(`UPDATE branches SET restore_state = 'needed', restore_at = ? WHERE id = ?`, [nowIso(), row.id]);
    await hqAudit(q, 'branch.instance-changed', 'branch', row.id, { code: row.code });
  }
  return 'needed';
}

/**
 * Tell every branch who the branches are (docs/15 §4): the directory row and a line for everyone in the change log. Call whenever a branch is added or
 * changed. A branch uses it to choose where to send stock and to know whether it may (a sale branch cannot send to another sale branch).
 */
async function syncDirectory(q: Queryable, id: number): Promise<void> {
  const b = await q.one<BranchRow>('SELECT * FROM branches WHERE id = ?', [id]);
  if (!b) return;
  await q.run(
    `INSERT INTO branch_directory (id, code, name, kind, active) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET code = excluded.code, name = excluded.name, kind = excluded.kind, active = excluded.active`,
    [b.id, b.code, b.name, b.kind, b.active],
  );
  await q.run('INSERT INTO change_log (tbl, pk, op, created_at) VALUES (?, ?, ?, ?)', ['branch_directory', b.id, 'u', nowIso()]);
}

/** The audit log (staff/context.ts): the actor of the transaction is recorded with each row. */
export const hqAudit = writeAudit;

export type BranchListItem = {
  id: number;
  code: string;
  name: string;
  kind: BranchKind;
  active: boolean;
  connected: boolean;
  enrolPending: boolean;
  enrolledAt: string | null;
  lastSeenAt: string | null;
  /** Null normally. 'needed': HQ is refusing this branch (a different database connected); 'pending' and 'running': its history is being restored (docs/24). */
  restoreState: RestoreState | null;
};

export async function listBranches(q: Queryable): Promise<BranchListItem[]> {
  const rows = await q.all<BranchRow>('SELECT * FROM branches ORDER BY id');
  const now = nowIso();
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    kind: r.kind,
    active: r.active === 1,
    connected: r.token_hash !== null,
    enrolPending: r.enrol_hash !== null && r.enrol_expires_at !== null && r.enrol_expires_at > now,
    enrolledAt: r.enrolled_at,
    lastSeenAt: r.last_seen_at,
    restoreState: r.restore_state,
  }));
}

async function issueCode(q: Queryable, id: number): Promise<{ code: string; expiresAt: string }> {
  const code = newOneTimeCode();
  const expiresAt = new Date(Date.now() + ENROL_CODE_MINUTES * 60_000).toISOString();
  await q.run('UPDATE branches SET enrol_hash = ?, enrol_expires_at = ? WHERE id = ?', [sha256(normaliseCode(code)), expiresAt, id]);
  return { code, expiresAt };
}

/**
 * Add a branch row and tell every branch about it. With `tokenHash` the branch is connected at once (a branch that asked to join brought its own
 * secret: docs/12 §26); without it the branch waits for a one-time code.
 */
export async function insertBranch(
  q: Queryable,
  input: { code: string; name: string; kind: BranchKind; tokenHash?: string },
): Promise<Branch> {
  const code = input.code.trim().toUpperCase();
  if (await q.one('SELECT 1 FROM branches WHERE code = ?', [code]))
    throw E.conflict('BRANCH_CODE_TAKEN', `A branch with the code "${code}" already exists`);
  const now = nowIso();
  const created = await q.one<{ id: number }>(
    'INSERT INTO branches (code, name, kind, created_at, token_hash, enrolled_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
    [code, input.name, input.kind, now, input.tokenHash ?? null, input.tokenHash ? now : null, input.tokenHash ? now : null],
  );
  await syncDirectory(q, created!.id);
  return { id: created!.id, code, name: input.name, kind: input.kind };
}

export async function createBranch(
  q: Queryable,
  input: { code: string; name: string; kind?: BranchKind },
): Promise<{ branch: Branch; enrolCode: string; expiresAt: string }> {
  const kind = input.kind ?? 'sale';
  const branch = await insertBranch(q, { code: input.code, name: input.name, kind });
  const code = branch.code;
  const created = { id: branch.id };
  const issued = await issueCode(q, created!.id);
  await hqAudit(q, 'branch.create', 'branch', created!.id, { code, name: input.name, kind });
  return { branch: { id: created!.id, code, name: input.name, kind }, enrolCode: issued.code, expiresAt: issued.expiresAt };
}

export async function newEnrolCodeFor(q: Queryable, id: number): Promise<{ code: string; expiresAt: string }> {
  const b = await q.one<BranchRow>('SELECT * FROM branches WHERE id = ?', [id]);
  if (!b) throw E.notFound('Branch');
  if (!b.active) throw E.unprocessable('BRANCH_INACTIVE', 'This branch is switched off');
  const issued = await issueCode(q, id);
  await hqAudit(q, 'branch.enrol-code', 'branch', id);
  return issued;
}

/** A branch trades its one-time code for its token (shown once). Replaces any token it had, so a rebuilt branch server starts clean. */
export async function enrolBranch(
  q: Queryable,
  code: string,
  instance?: string,
): Promise<{ token: string; branch: Branch; restore: RestoreState | null }> {
  const row = await q.one<BranchRow>('SELECT * FROM branches WHERE enrol_hash = ? AND active = 1', [sha256(normaliseCode(code))]);
  if (!row || !row.enrol_expires_at || row.enrol_expires_at <= nowIso())
    throw new AppError(422, 'ENROL_CODE_INVALID', 'That code is wrong, already used or has expired. Ask for a new one.');
  const token = newToken();
  await q.run(
    'UPDATE branches SET token_hash = ?, enrolled_at = ?, last_seen_at = ?, enrol_hash = NULL, enrol_expires_at = NULL WHERE id = ?',
    [sha256(token), nowIso(), nowIso(), row.id],
  );
  await hqAudit(q, 'branch.enrol', 'branch', row.id, { code: row.code });
  // The database that connects now may or may not be the one HQ knew: after "replace" it is adopted and restored; a different one with history is refused.
  const restore = await applyInstance(q, row, instance);
  return { token, branch: toBranch(row), restore };
}

/**
 * An admin replaces a branch's server (docs/24 §3): the old token stops working, the next database to connect with this code is adopted as the branch and
 * has its history restored from HQ, and HQ refuses the branch's facts until the restore is verified. Only for a branch that has connected before.
 */
export async function replaceBranch(q: Queryable, id: number): Promise<{ code: string; expiresAt: string }> {
  const b = await q.one<BranchRow>('SELECT * FROM branches WHERE id = ?', [id]);
  if (!b) throw E.notFound('Branch');
  if (!b.active) throw E.unprocessable('BRANCH_INACTIVE', 'This branch is switched off');
  if (b.enrolled_at === null)
    throw E.conflict(
      'BRANCH_NEVER_CONNECTED',
      'This branch has never connected, so there is no history to restore. Use "New code" instead.',
    );
  await q.run(`UPDATE branches SET token_hash = NULL, instance_id = NULL, restore_state = 'pending', restore_at = ? WHERE id = ?`, [
    nowIso(),
    id,
  ]);
  const issued = await issueCode(q, id);
  await hqAudit(q, 'branch.replace', 'branch', id, { code: b.code });
  return issued;
}

export async function revokeBranch(q: Queryable, id: number): Promise<void> {
  const r = await q.run('UPDATE branches SET token_hash = NULL, enrol_hash = NULL, enrol_expires_at = NULL WHERE id = ?', [id]);
  if (r.changes === 0) throw E.notFound('Branch');
  await hqAudit(q, 'branch.revoke', 'branch', id);
}

export async function updateBranch(q: Queryable, id: number, patch: { name?: string; active?: boolean; kind?: BranchKind }): Promise<void> {
  const b = await q.one<BranchRow>('SELECT * FROM branches WHERE id = ?', [id]);
  if (!b) throw E.notFound('Branch');
  // A branch that has connected may have sold (or received stock): it cannot become the other kind. Add a new branch instead.
  if (patch.kind !== undefined && patch.kind !== b.kind) {
    if (b.enrolled_at !== null)
      throw E.conflict(
        'BRANCH_KIND_LOCKED',
        'This branch has already connected, so its kind cannot change. Add a new branch of the other kind.',
      );
    await q.run('UPDATE branches SET kind = ? WHERE id = ?', [patch.kind, id]);
  }
  if (patch.name !== undefined) await q.run('UPDATE branches SET name = ? WHERE id = ?', [patch.name, id]);
  if (patch.active !== undefined) await q.run('UPDATE branches SET active = ? WHERE id = ?', [patch.active ? 1 : 0, id]);
  await syncDirectory(q, id);
  await hqAudit(q, 'branch.update', 'branch', id, { before: { name: b.name, active: b.active === 1, kind: b.kind }, after: patch });
}

/** What a branch said about its software in the headers of this call (docs/07 §5). Either part may be missing (older software). */
export type SeenVersion = { protocol?: number; version?: string };

/** Which branch does this token belong to? An unknown token, or one of a switched-off branch, is refused. A changed version or protocol is noted. */
export async function resolveBranch(
  q: Queryable,
  token: string | undefined,
  seenVersion: SeenVersion = {},
  instance?: string,
): Promise<ResolvedBranch> {
  const row = token ? await q.one<BranchRow>('SELECT * FROM branches WHERE token_hash = ? AND active = 1', [sha256(token)]) : undefined;
  if (!row) throw new AppError(401, 'BRANCH_UNKNOWN', 'This branch is not connected to HQ (or was switched off). Ask HQ for a new code.');
  const seen = row.last_seen_at ? Date.parse(row.last_seen_at) : 0;
  if (Date.now() - seen > SEEN_EVERY_SECONDS * 1000) await q.run('UPDATE branches SET last_seen_at = ? WHERE id = ?', [nowIso(), row.id]);
  // Noted only when it changed, and only what the branch said (a branch that says nothing keeps what HQ knew).
  const protocol = seenVersion.protocol ?? row.sync_protocol;
  const version = seenVersion.version ?? row.app_version;
  if (protocol !== row.sync_protocol || version !== row.app_version)
    await q.run('UPDATE branches SET sync_protocol = ?, app_version = ?, version_at = ? WHERE id = ?', [
      protocol,
      version,
      nowIso(),
      row.id,
    ]);
  const restoreState = await applyInstance(q, row, instance);
  return { ...toBranch(row), restoreState };
}
