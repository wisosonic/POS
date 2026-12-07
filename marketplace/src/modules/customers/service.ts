import type { Database, Queryable } from '@pos/core/adapter';
import { newToken, sha256 } from '@pos/core/credentials';
import { AppError, E } from '@pos/core/errors';
import { hash, verify } from '@node-rs/argon2';
import { phoneKey } from '@pos/shared/phone';

// Customer accounts of the online shop (docs/22 §5): a phone number and a password, no outside service. A customer is one person by their phone key.
// A wrong phone and a wrong password get ONE answer, and a phone that fails again and again is locked for a while.

export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 8;
const MAX_FAILS = 5;
const LOCK_MINUTES = 10;
const nowIso = () => new Date().toISOString();

export type Customer = { id: number; name: string; phone: string };

const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
// Checked when the phone is unknown, so an unknown phone takes as long as a wrong password (no way to tell them apart by timing).
let decoy: Promise<string> | undefined;
const decoyHash = () => (decoy ??= hash('decoy-password-not-used', ARGON));

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON);

/** A customer keeps at most this many sign-ins (the newest); older and expired ones are removed, so the table cannot grow without end. */
export const MAX_SESSIONS = 10;

async function startSession(q: Queryable, customerId: number): Promise<{ token: string; expiresAt: string }> {
  await q.run('DELETE FROM customer_sessions WHERE customer_id = ? AND expires_at <= ?', [customerId, nowIso()]);
  // Keep the newest few. The ones to keep are read first and the rest deleted by name: MySQL and MariaDB refuse a LIMIT inside an IN sub-select.
  const keep = (
    await q.all<{ token_hash: string }>('SELECT token_hash FROM customer_sessions WHERE customer_id = ? ORDER BY created_at DESC LIMIT ?', [
      customerId,
      MAX_SESSIONS - 1,
    ])
  ).map((r) => r.token_hash);
  if (keep.length === MAX_SESSIONS - 1)
    await q.run(`DELETE FROM customer_sessions WHERE customer_id = ? AND token_hash NOT IN (${keep.map(() => '?').join(', ')})`, [
      customerId,
      ...keep,
    ]);
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  await q.run('INSERT INTO customer_sessions (token_hash, customer_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [
    sha256(token),
    customerId,
    nowIso(),
    expiresAt,
  ]);
  return { token, expiresAt };
}

/** `passwordHash` is made BEFORE the transaction (hashing is slow: nothing slow may happen inside one). */
export async function signUp(q: Queryable, input: { name: string; phone: string; passwordHash: string }) {
  const key = phoneKey(input.phone);
  if (!key) throw E.validation('That does not look like a phone number');
  if (await q.one('SELECT 1 AS x FROM customers WHERE phone_key = ?', [key]))
    throw E.conflict('PHONE_TAKEN', 'This phone number already has an account. Sign in instead.');
  const row = (await q.one<{ id: number }>(
    'INSERT INTO customers (phone, phone_key, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
    [input.phone.trim(), key, input.name, input.passwordHash, nowIso()],
  ))!;
  const session = await startSession(q, row.id);
  return { customer: { id: row.id, name: input.name, phone: input.phone.trim() } satisfies Customer, ...session };
}

type CustomerRow = { id: number; phone: string; name: string; password_hash: string; failed_logins: number; locked_until: string | null };

/** Sign in. The password check (slow) happens outside any transaction; only the small writes after it are inside one. */
export async function logIn(db: Database, phone: string, password: string) {
  const bad = () => new AppError(401, 'INVALID_CREDENTIALS', 'The phone number or the password is wrong');
  const key = phoneKey(phone);
  const row = key ? await db.one<CustomerRow>('SELECT * FROM customers WHERE phone_key = ?', [key]) : undefined;
  if (row?.locked_until && row.locked_until > nowIso())
    throw new AppError(429, 'ACCOUNT_LOCKED', 'Too many wrong tries. Please wait a few minutes and try again.', {
      retryAfterSeconds: LOCK_MINUTES * 60,
    });
  const ok = await verify(row?.password_hash ?? (await decoyHash()), password).catch(() => false);
  if (!row || !ok) {
    if (row) {
      const fails = row.failed_logins + 1;
      await db.run('UPDATE customers SET failed_logins = ?, locked_until = ? WHERE id = ?', [
        fails >= MAX_FAILS ? 0 : fails,
        fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null,
        row.id,
      ]);
    }
    throw bad();
  }
  return db.tx(async (tx) => {
    await tx.run('UPDATE customers SET failed_logins = 0, locked_until = NULL WHERE id = ?', [row.id]);
    const session = await startSession(tx, row.id);
    return { customer: { id: row.id, name: row.name, phone: row.phone } satisfies Customer, ...session };
  });
}

export async function customerOfToken(q: Queryable, token: string): Promise<Customer | undefined> {
  const row = await q.one<{ id: number; name: string; phone: string; expires_at: string }>(
    `SELECT c.id, c.name, c.phone, s.expires_at FROM customer_sessions s JOIN customers c ON c.id = s.customer_id WHERE s.token_hash = ?`,
    [sha256(token)],
  );
  if (!row || row.expires_at <= nowIso()) return undefined;
  return { id: row.id, name: row.name, phone: row.phone };
}

export async function logOut(q: Queryable, token: string): Promise<void> {
  await q.run('DELETE FROM customer_sessions WHERE token_hash = ?', [sha256(token)]);
}

// ---- saved addresses
type AddressRow = { id: number; label: string; zone_id: number | null; text: string };
export const MAX_ADDRESSES = 10;

export const listAddresses = async (q: Queryable, customerId: number) =>
  (await q.all<AddressRow>('SELECT id, label, zone_id, text FROM addresses WHERE customer_id = ? ORDER BY id', [customerId])).map((a) => ({
    id: a.id,
    label: a.label,
    zoneId: a.zone_id,
    text: a.text,
  }));

export async function addAddress(q: Queryable, customerId: number, a: { label: string; zoneId?: number; text: string }) {
  const n = (await q.one<{ n: number }>('SELECT COUNT(*) AS n FROM addresses WHERE customer_id = ?', [customerId]))!.n;
  if (n >= MAX_ADDRESSES) throw E.unprocessable('TOO_MANY_ADDRESSES', `You can save up to ${MAX_ADDRESSES} addresses. Remove one first.`);
  const row = (await q.one<{ id: number }>(
    'INSERT INTO addresses (customer_id, label, zone_id, text, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
    [customerId, a.label, a.zoneId ?? null, a.text, nowIso()],
  ))!;
  return { id: row.id, label: a.label, zoneId: a.zoneId ?? null, text: a.text };
}

export async function removeAddress(q: Queryable, customerId: number, id: number): Promise<void> {
  const r = await q.run('DELETE FROM addresses WHERE id = ? AND customer_id = ?', [id, customerId]);
  if (r.changes === 0) throw E.notFound('Address');
}

/** Change a password: the current one must be right (checked outside any transaction, it is slow); every sign-in but this one ends. */
export async function changePassword(db: Database, customerId: number, keepToken: string, current: string, next: string): Promise<void> {
  const row = await db.one<{ password_hash: string }>('SELECT password_hash FROM customers WHERE id = ?', [customerId]);
  const ok = row ? await verify(row.password_hash, current).catch(() => false) : false;
  if (!ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'The current password is wrong');
  const passwordHash = await hashPassword(next);
  await db.tx(async (tx) => {
    await tx.run('UPDATE customers SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?', [passwordHash, customerId]);
    await tx.run('DELETE FROM customer_sessions WHERE customer_id = ? AND token_hash <> ?', [customerId, sha256(keepToken)]);
  });
}
