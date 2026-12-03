import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Queryable } from '@pos/core/adapter';
import { AppError, E } from '@pos/core/errors';
import { parse } from '@pos/core/validate';
import { hashPassword } from '../../auth/password';
import { asStaff, type Staff } from '../staff/context';
import { checkPassword, createUser, MAX_PASSWORD, normaliseUsername, USERNAME } from '../staff/users';

// First run of a new HQ (docs/23-first-run.md §7). An HQ with no staff accounts can make its first admin from the HQ machine itself and nowhere else.
// HQ is on the internet, so this is as narrow as it can be: no accounts yet, a loopback connection, nothing forwarded, a rate limit, a small body. A TLS
// proxy in front of HQ forwards every request (and adds X-Forwarded-For), so the public address is REFUSED here by design: open HQ on its own machine at
// http://127.0.0.1:4000 (or through an SSH tunnel to it), or use the command (`npm run create-admin --prefix cloud-hq`).

const LIMIT = { max: 5, timeWindow: '1 minute' };
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** True only for a connection made on this machine itself. The address is the socket's, never a header (HQ may trust a proxy, so `req.ip` is not enough). */
export function fromThisMachine(req: FastifyRequest): boolean {
  if (req.headers['x-forwarded-for'] || req.headers['forwarded'] || req.headers['x-real-ip']) return false;
  return LOOPBACK.has(req.socket.remoteAddress ?? '');
}

const FIRST_RUN: Staff = {
  id: null,
  username: 'first-run',
  name: 'first run',
  role: 'admin',
  mustResetPassword: false,
  actor: 'first-run',
};

const adminBody = z.object({
  username: z.string().max(80),
  name: z.string().trim().min(1).max(120),
  password: z.string().max(MAX_PASSWORD),
});

export default async function setupRoutes(app: FastifyInstance) {
  const db = app.database;
  const noAccounts = async (q: Queryable) => ((await q.one<{ n: number }>('SELECT COUNT(*) AS n FROM hq_users'))?.n ?? 0) === 0;

  // Does this HQ still need its first admin, and is this request allowed to make it? Nothing else is said.
  app.get('/setup/state', async (req) => ({ needsSetup: await noAccounts(db), fromThisMachine: fromThisMachine(req) }));

  app.post('/setup/admin', { config: { rateLimit: LIMIT }, bodyLimit: 4 * 1024 }, async (req, reply) => {
    if (!fromThisMachine(req))
      throw new AppError(
        403,
        'SETUP_FROM_HQ_MACHINE_ONLY',
        'The first HQ admin can only be made on the HQ machine itself (http://127.0.0.1:4000, or an SSH tunnel to it), never through the public address.',
      );
    const b = parse(adminBody, req.body);
    const username = normaliseUsername(b.username);
    if (!USERNAME.test(username))
      throw new AppError(
        422,
        'VALIDATION',
        'The user name has 3 to 40 characters: letters, digits, dot, dash and underscore, starting with a letter or digit',
      );
    checkPassword(b.password); // at least 12 characters, like every HQ account
    const passwordHash = await hashPassword(b.password); // slow work first, never inside the transaction
    const user = await asStaff(db, FIRST_RUN, async (tx) => {
      // Checked again inside the transaction: two callers at the same moment cannot both make an admin.
      if (!(await noAccounts(tx))) throw E.conflict('ALREADY_SET_UP', 'This HQ already has accounts. Sign in instead.');
      return createUser(tx, { username, name: b.name, role: 'admin', passwordHash, mustReset: false });
    });
    return reply.status(201).send({ id: user.id, username: user.username, name: user.name, role: user.role });
  });
}
