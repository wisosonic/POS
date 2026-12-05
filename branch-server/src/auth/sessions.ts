import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from '../db/adapter';
import type { Role } from './permissions';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_DAYS = 7;
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

export type UserRow = {
  id: number;
  username: string;
  name: string;
  role: Role;
  password_hash: string;
  pin_hash: string | null;
  active: number;
  must_reset_password: number;
};

export const publicUser = (u: UserRow) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  role: u.role,
  mustResetPassword: u.must_reset_password === 1,
});

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- refresh tokens (rotating, stored hashed)

export async function issueRefreshToken(q: Queryable, userId: number): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86_400_000);
  await q.run('INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [
    userId,
    sha256(token),
    expiresAt.toISOString(),
  ]);
  return { token, expiresAt };
}

export type RotateResult = { userId: number } | 'invalid' | 'reused';

/**
 * Exchange a refresh token for a new one. A token can be used once: presenting an already-used token means it
 * may have been stolen, so every session of that user is revoked ("reused").
 */
export async function consumeRefreshToken(q: Queryable, token: string): Promise<RotateResult> {
  const row = await q.one<{ id: number; user_id: number; expires_at: string; revoked_at: string | null }>(
    'SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!row) return 'invalid';
  if (row.revoked_at) {
    await revokeAllRefreshTokens(q, row.user_id);
    return 'reused';
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) return 'invalid';
  await q.run('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?', [new Date().toISOString(), row.id]);
  return { userId: row.user_id };
}

export async function revokeRefreshToken(q: Queryable, token: string): Promise<void> {
  await q.run('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL', [
    new Date().toISOString(),
    sha256(token),
  ]);
}

export async function revokeAllRefreshTokens(q: Queryable, userId: number): Promise<void> {
  await q.run('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [new Date().toISOString(), userId]);
}

// ---------------------------------------------------------------- lockout

/**
 * Lockout key is a username for password logins, or "pin:<userId>" for PIN logins.
 * Locked = MAX_FAILED_ATTEMPTS failures since the last success, the latest one less than LOCKOUT_MINUTES ago.
 * Attempts made while locked are not recorded, so the lock does not extend itself.
 * Returns the seconds to wait, or 0 when not locked.
 */
export async function lockoutRemainingSeconds(q: Queryable, key: string, now = Date.now()): Promise<number> {
  const lastOk = (await q.one<{ at: string | null }>('SELECT max(at) AS at FROM login_attempts WHERE lower(username) = lower(?) AND success = 1', [
    key,
  ])) ?? {
    at: null,
  };
  // Only failures inside the lockout window and after the last success count, so a lock expires cleanly.
  const windowStart = new Date(now - LOCKOUT_MINUTES * 60_000).toISOString();
  const since = lastOk.at && lastOk.at > windowStart ? lastOk.at : windowStart;
  const failures = (await q.one<{ n: number | string; last: string | null }>(
    'SELECT count(*) AS n, max(at) AS last FROM login_attempts WHERE lower(username) = lower(?) AND success = 0 AND at > ?',
    [key, since],
  )) ?? { n: 0, last: null };
  if (Number(failures.n) < MAX_FAILED_ATTEMPTS || !failures.last) return 0;
  const until = new Date(failures.last).getTime() + LOCKOUT_MINUTES * 60_000;
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export async function recordAttempt(q: Queryable, key: string, success: boolean): Promise<void> {
  await q.run('INSERT INTO login_attempts (username, success, at) VALUES (?, ?, ?)', [key, success ? 1 : 0, new Date().toISOString()]);
}
