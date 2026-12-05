import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { E } from '../../errors';
import { hashPassword } from '../../auth/password';
import { revokeAllRefreshTokens } from '../../auth/sessions';
import { parse } from '../../util/validate';
import { writeAuditQ } from '../audit/service';
import type { Param, Queryable } from '../../db/adapter';

const role = z.enum(['cashier', 'manager', 'admin']);
const username = z
  .string()
  .min(3)
  .max(32)
  .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, digits, dot, dash or underscore');
const password = z.string().min(8).max(256);
const pin = z.string().regex(/^\d{4,8}$/, 'PIN must be 4 to 8 digits');

const createBody = z.object({
  username,
  name: z.string().min(1).max(100),
  role,
  password,
  pin: pin.optional(),
  phone: z.string().max(50).optional(),
  email: z.string().max(100).optional(),
});

const patchBody = z
  .object({
    name: z.string().min(1).max(100),
    role,
    active: z.boolean(),
    password,
    pin: pin.nullable(),
    phone: z.string().max(50).nullable(),
    email: z.string().max(100).nullable(),
    mustResetPassword: z.boolean(),
  })
  .partial();

type Row = {
  id: number;
  username: string;
  name: string;
  role: string;
  active: number;
  must_reset_password: number;
  phone: string | null;
  email: string | null;
  pin_hash: string | null;
  created_at: string;
  hq_id: number | null;
};

// Never include password_hash or pin_hash. Only whether a PIN exists.
const toJson = (u: Row) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  role: u.role,
  active: u.active === 1,
  mustResetPassword: u.must_reset_password === 1,
  phone: u.phone,
  email: u.email,
  hasPin: u.pin_hash !== null,
  createdAt: u.created_at,
  /** Made and kept by HQ (QUESTIONS #21): changed there, not here. */
  managedByHq: u.hq_id !== null,
});

const pinCashierOnly = () =>
  E.unprocessable('PIN_CASHIER_ONLY', 'Only cashiers can have a PIN. Managers and admins sign in with their password.');

// Once the branch is connected, HQ makes the managers and admins (QUESTIONS #21 option C, docs/12 §36); the cashiers are still made here.
const hqOwnsManagers = () =>
  E.conflict(
    'HQ_OWNS_MANAGERS',
    'Managers and admins of a connected branch are made at HQ (Branch accounts). Cashiers are still made here.',
  );
const hqOwnsAccount = () => E.conflict('HQ_OWNS_ACCOUNT', 'This account is managed at HQ: change it there.');

const lastAdmin = () => E.unprocessable('LAST_ADMIN', 'There must always be at least one active admin');

const COLUMNS = 'id, username, name, role, active, must_reset_password, phone, email, pin_hash, created_at, hq_id';

export default async function userRoutes(app: FastifyInstance) {
  const db = app.database;
  // Connected to HQ? (same question as catalog/hqOwned, asked through the adapter)
  const hqOwnsCatalog = async (q: Queryable) => !!(await q.one('SELECT 1 FROM hq_link WHERE id = 1'));
  const admin = { preHandler: app.requireRole('admin') };

  app.get('/users', admin, async () => ({
    data: (await db.all<Row>(`SELECT ${COLUMNS} FROM users WHERE deleted_at IS NULL ORDER BY lower(username)`)).map(toJson),
  }));

  const otherActiveAdmins = async (id: number) =>
    Number(
      (
        await db.one<{ n: number | string }>(
          `SELECT count(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND deleted_at IS NULL AND id <> ?`,
          [id],
        )
      )?.n ?? 0,
    );

  // Cashiers pick their name on the PIN screen. Names only, no secrets.
  app.get('/users/pin-list', { preHandler: app.authenticate }, async () => ({
    data: await db.all(`SELECT id, name FROM users WHERE active = 1 AND role = 'cashier' AND pin_hash IS NOT NULL ORDER BY name`),
  }));

  app.post('/users', admin, async (req, reply) => {
    const b = parse(createBody, req.body);
    if (b.pin && b.role !== 'cashier') throw pinCashierOnly();
    if (b.role !== 'cashier' && (await hqOwnsCatalog(db))) throw hqOwnsManagers();
    if (await db.one('SELECT 1 FROM users WHERE lower(username) = lower(?)', [b.username]))
      throw E.conflict('USERNAME_TAKEN', 'That username is already in use');
    const passwordHash = await hashPassword(b.password);
    const pinHash = b.pin ? await hashPassword(b.pin) : null;

    const id = await db.tx(async (tx) => {
      const newId = Number(
        (
          await tx.one<{ id: number | string }>(
            'INSERT INTO users (username, name, role, password_hash, pin_hash, phone, email) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
            [b.username, b.name, b.role, passwordHash, pinHash, b.phone ?? null, b.email ?? null],
          )
        )?.id,
      );
      await writeAuditQ(tx, {
        userId: req.auth.id,
        action: 'user.create',
        entity: 'user',
        entityId: newId,
        after: { username: b.username, name: b.name, role: b.role, hasPin: pinHash !== null },
      });
      return newId;
    });
    return reply.status(201).send(toJson((await db.one<Row>(`SELECT ${COLUMNS} FROM users WHERE id = ?`, [id])) as Row));
  });

  app.patch('/users/:id', admin, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const b = parse(patchBody, req.body);
    const before = await db.one<Row>(`SELECT ${COLUMNS} FROM users WHERE id = ? AND deleted_at IS NULL`, [id]);
    if (!before) throw E.notFound('User');
    if (before.hq_id !== null) throw hqOwnsAccount();
    if (b.role !== undefined && b.role !== 'cashier' && before.role === 'cashier' && (await hqOwnsCatalog(db))) throw hqOwnsManagers();

    // Safety rail: an admin cannot deactivate or demote their own account. Only admins can edit users, so this also
    // guarantees the shop always keeps at least one active admin.
    const losesAdmin =
      before.role === 'admin' && before.active === 1 && (b.active === false || (b.role !== undefined && b.role !== 'admin'));
    if (losesAdmin && id === req.auth.id) {
      throw E.unprocessable('CANNOT_DEMOTE_SELF', 'You cannot deactivate or demote your own account');
    }
    if (losesAdmin && (await otherActiveAdmins(id)) === 0) throw lastAdmin();

    const roleAfter = b.role ?? before.role;
    if (b.pin && roleAfter !== 'cashier') throw pinCashierOnly();
    // Promoting a cashier takes their PIN away: it must not linger on an account that now has more power.
    const dropPin = b.pin === null || (roleAfter !== 'cashier' && before.pin_hash !== null);

    const passwordHash = b.password ? await hashPassword(b.password) : undefined;
    const pinHash = b.pin ? await hashPassword(b.pin) : undefined;

    await db.tx(async (tx) => {
      const sets: string[] = [];
      const vals: unknown[] = [];
      const set = (col: string, v: unknown) => (sets.push(`${col} = ?`), vals.push(v));
      if (b.name !== undefined) set('name', b.name);
      if (b.role !== undefined) set('role', b.role);
      if (b.active !== undefined) set('active', b.active ? 1 : 0);
      if (b.phone !== undefined) set('phone', b.phone);
      if (b.email !== undefined) set('email', b.email);
      if (b.mustResetPassword !== undefined) set('must_reset_password', b.mustResetPassword ? 1 : 0);
      if (passwordHash) set('password_hash', passwordHash);
      if (dropPin) set('pin_hash', null);
      else if (pinHash) set('pin_hash', pinHash);
      if (sets.length) await tx.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...vals, id] as Param[]);

      // A changed password or a deactivation ends every existing session of that user.
      if (passwordHash || b.active === false) await revokeAllRefreshTokens(tx, id);

      await writeAuditQ(tx, {
        userId: req.auth.id,
        action: 'user.update',
        entity: 'user',
        entityId: id,
        before: { name: before.name, role: before.role, active: before.active === 1 },
        after: {
          ...(b.name !== undefined && { name: b.name }),
          ...(b.role !== undefined && { role: b.role }),
          ...(b.active !== undefined && { active: b.active }),
          ...(passwordHash && { passwordChanged: true }),
          ...(b.pin !== undefined && { pinChanged: true }),
        },
      });
    });
    return toJson((await db.one<Row>(`SELECT ${COLUMNS} FROM users WHERE id = ?`, [id])) as Row);
  });

  // "Deleting" a person hides them and ends their access; the row stays because sales, returns, approvals and the audit log point
  // at it (history is never rewritten). Their username is freed so it can be used again. Never the last admin, never yourself.
  app.delete('/users/:id', admin, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const before = await db.one<Row>(`SELECT ${COLUMNS} FROM users WHERE id = ? AND deleted_at IS NULL`, [id]);
    if (!before) throw E.notFound('User');
    if (before.hq_id !== null) throw hqOwnsAccount();
    if (id === req.auth.id) throw E.unprocessable('CANNOT_DELETE_SELF', 'You cannot delete your own account');
    if (before.role === 'admin' && before.active === 1 && (await otherActiveAdmins(id)) === 0) throw lastAdmin();

    // The password is replaced by one nobody knows, so nothing can ever sign in as this row.
    const unusable = await hashPassword(randomBytes(32).toString('hex'));
    await db.tx(async (tx) => {
      await tx.run(`UPDATE users SET deleted_at = ?, active = 0, pin_hash = NULL, password_hash = ?, username = ? WHERE id = ?`, [
        new Date().toISOString(),
        unusable,
        `${before.username}~deleted${id}`,
        id,
      ]);
      await revokeAllRefreshTokens(tx, id);
      await writeAuditQ(tx, {
        userId: req.auth.id,
        action: 'user.delete',
        entity: 'user',
        entityId: id,
        before: { username: before.username, name: before.name, role: before.role },
      });
    });
    return reply.status(204).send();
  });
}
