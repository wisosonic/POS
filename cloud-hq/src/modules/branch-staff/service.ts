import type { Queryable } from '@pos/core/adapter';
import { AppError } from '@pos/core/errors';
import { writeAudit } from '../staff/context';
import { USERNAME, normaliseUsername } from '../staff/users';

// The managers and admins of the branches, owned by HQ (QUESTIONS #21 option C, docs/12 §36). An account is made here, assigned to the branches it works
// at, and sent down to those branches (the `users` table of the shared list); cashiers are made at each branch and never come here. The password hash
// is stored for sending and is never returned by any route or written to an audit row.

const nowIso = () => new Date().toISOString();
const log = (q: Queryable, pk: number, branchId: number) =>
  q.run('INSERT INTO change_log (tbl, pk, op, created_at, branch_id) VALUES (?, ?, ?, ?, ?)', ['users', pk, 'u', nowIso(), branchId]);

export type Role = 'manager' | 'admin';
type Row = {
  id: number;
  username: string;
  name: string;
  role: Role;
  active: number;
  must_reset_password: number;
  password_version: number;
  created_at: string;
};
export type BranchStaffJson = {
  id: number;
  username: string;
  name: string;
  role: Role;
  active: boolean;
  mustResetPassword: boolean;
  passwordVersion: number;
  branchIds: number[];
  createdAt: string;
};

const COLUMNS = 'id, username, name, role, active, must_reset_password, password_version, created_at';
const get = (q: Queryable, id: number) => q.one<Row>(`SELECT ${COLUMNS} FROM users WHERE id = ?`, [id]);

async function branchIdsOf(q: Queryable, id: number): Promise<number[]> {
  return (await q.all<{ branch_id: number }>('SELECT branch_id FROM user_branches WHERE user_id = ? ORDER BY branch_id', [id])).map(
    (r) => r.branch_id,
  );
}

async function json(q: Queryable, u: Row): Promise<BranchStaffJson> {
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role,
    active: u.active === 1,
    mustResetPassword: u.must_reset_password === 1,
    passwordVersion: u.password_version,
    branchIds: await branchIdsOf(q, u.id),
    createdAt: u.created_at,
  };
}

export async function listBranchStaff(q: Queryable, branchId?: number): Promise<BranchStaffJson[]> {
  const rows =
    branchId === undefined
      ? await q.all<Row>(`SELECT ${COLUMNS} FROM users ORDER BY username`)
      : await q.all<Row>(
          `SELECT ${COLUMNS} FROM users WHERE id IN (SELECT user_id FROM user_branches WHERE branch_id = ?) ORDER BY username`,
          [branchId],
        );
  return Promise.all(rows.map((r) => json(q, r)));
}

export async function branchStaffJson(q: Queryable, id: number): Promise<BranchStaffJson> {
  const u = await get(q, id);
  if (!u) throw new AppError(404, 'NOT_FOUND', 'Account not found');
  return json(q, u);
}

/** Tell every branch the account is (or was just) assigned to its current row. */
async function publish(q: Queryable, id: number, extra: number[] = []): Promise<void> {
  for (const b of new Set([...(await branchIdsOf(q, id)), ...extra])) await log(q, id, b);
}

async function setBranches(q: Queryable, id: number, branchIds: number[]): Promise<number[]> {
  const wanted = [...new Set(branchIds)];
  if (wanted.length === 0) throw new AppError(422, 'NO_BRANCH', 'Assign the account to at least one branch');
  for (const b of wanted)
    if (!(await q.one('SELECT 1 AS x FROM branches WHERE id = ? AND active = 1', [b])))
      throw new AppError(422, 'UNKNOWN_BRANCH', `Branch ${b} does not exist or is not active`);
  const have = await branchIdsOf(q, id);
  const removed = have.filter((x) => !wanted.includes(x));
  for (const b of removed) await q.run('DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?', [id, b]);
  for (const b of wanted.filter((x) => !have.includes(x)))
    await q.run('INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)', [id, b]);
  return removed; // told too: its copy is switched off
}

/** `passwordHash` is already hashed (hashing is slow and happens before the transaction). */
export async function createBranchStaff(
  q: Queryable,
  input: { username: string; name: string; role: Role; passwordHash: string; branchIds: number[] },
): Promise<number> {
  const username = normaliseUsername(input.username);
  if (!USERNAME.test(username) || username.length > 32)
    throw new AppError(422, 'BAD_USERNAME', 'The name has 3 to 32 letters, digits, dot, dash or underscore');
  if (await q.one('SELECT 1 AS x FROM users WHERE username = ?', [username]))
    throw new AppError(409, 'DUPLICATE_USERNAME', 'That name is already used');
  const made = await q.one<{ id: number }>(
    'INSERT INTO users (username, name, role, password_hash, password_version, must_reset_password, active, created_at) VALUES (?, ?, ?, ?, 1, 1, 1, ?) RETURNING id',
    [username, input.name, input.role, input.passwordHash, nowIso()],
  );
  const id = made!.id;
  await setBranches(q, id, input.branchIds);
  await publish(q, id);
  await writeAudit(q, 'branch-staff.create', 'branch-staff', id, { username, role: input.role, branchIds: input.branchIds });
  return id;
}

export async function updateBranchStaff(
  q: Queryable,
  id: number,
  patch: { name?: string; role?: Role; active?: boolean; branchIds?: number[] },
): Promise<void> {
  const before = await get(q, id);
  if (!before) throw new AppError(404, 'NOT_FOUND', 'Account not found');
  await q.run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?', [
    patch.name ?? before.name,
    patch.role ?? before.role,
    patch.active === undefined ? before.active : patch.active ? 1 : 0,
    id,
  ]);
  const removed = patch.branchIds ? await setBranches(q, id, patch.branchIds) : [];
  await publish(q, id, removed);
  await writeAudit(q, 'branch-staff.update', 'branch-staff', id, patch);
}

/** HQ resets the password: the number goes up, so every assigned branch takes the new hash, and the person must choose their own at the next sign-in. */
export async function resetBranchStaffPassword(q: Queryable, id: number, passwordHash: string): Promise<void> {
  if (!(await get(q, id))) throw new AppError(404, 'NOT_FOUND', 'Account not found');
  await q.run('UPDATE users SET password_hash = ?, password_version = password_version + 1, must_reset_password = 1 WHERE id = ?', [
    passwordHash,
    id,
  ]);
  await publish(q, id);
  await writeAudit(q, 'branch-staff.password', 'branch-staff', id); // that it was reset, never what it is
}
