import { networkInterfaces } from 'node:os';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hashPassword } from '../../auth/password';
import { loadConfig } from '../../config';
import type { Queryable } from '../../db/adapter';
import { AppError, E } from '../../errors';
import { parse } from '../../util/validate';
import { writeAuditQ } from '../audit/service';

// First run of a new branch server (docs/23-first-run.md). A server with no accounts at all can make its first admin, from the server PC itself and
// nowhere else. These are two open doors, so they are narrow: no accounts yet, a loopback connection, nothing forwarded, a rate limit, a small body.

const LIMIT = { max: 5, timeWindow: '1 minute' };

const adminBody = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, digits, dot, dash or underscore'),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(256),
});

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** True only for a connection made on this PC itself. The address is the socket's (this server has no proxy in front: `trustProxy` is off). */
export function fromThisPc(req: FastifyRequest): boolean {
  // Anything that came through another program on this PC (a proxy, a tunnel) says so in these headers; it is not "this PC" in the sense that matters.
  if (req.headers['x-forwarded-for'] || req.headers['forwarded'] || req.headers['x-real-ip']) return false;
  return LOOPBACK.has(req.socket.remoteAddress ?? '');
}

const isPrivateV4 = (a: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);

export default async function setupRoutes(app: FastifyInstance) {
  const db = app.database;
  const admin = { preHandler: app.requireRole('admin') };
  const noAccounts = async (q: Queryable) => ((await q.one<{ n: number }>('SELECT COUNT(*) AS n FROM users'))?.n ?? 0) === 0;

  // Does this server still need its first admin, and is this request allowed to make it? Nothing else is said.
  app.get('/setup/state', async (req) => ({ needsSetup: await noAccounts(db), fromThisPc: fromThisPc(req) }));

  app.post('/setup/admin', { config: { rateLimit: LIMIT }, bodyLimit: 4 * 1024 }, async (req, reply) => {
    // The same refusal for "already set up" and for "not from here" would hide which one it is from a person at the keyboard, so each says what is wrong:
    // neither reveals anything an anonymous visitor could not already see in /setup/state.
    if (!fromThisPc(req))
      throw new AppError(
        403,
        'SETUP_FROM_SERVER_ONLY',
        'The first admin can only be made on the server PC itself. Open this page on that PC.',
      );
    const b = parse(adminBody, req.body);
    const passwordHash = await hashPassword(b.password); // slow work first, never inside the transaction
    const id = await db.tx(async (tx) => {
      // Checked again inside the transaction: two callers at the same moment cannot both make an admin.
      if (!(await noAccounts(tx))) throw E.conflict('ALREADY_SET_UP', 'This server already has accounts. Sign in instead.');
      const made = await tx.one<{ id: number }>(
        `INSERT INTO users (username, name, role, password_hash) VALUES (?, ?, 'admin', ?) RETURNING id`,
        [b.username, b.name, passwordHash],
      );
      await writeAuditQ(tx, {
        userId: made!.id,
        action: 'user.create',
        entity: 'user',
        entityId: made!.id,
        after: { username: b.username, name: b.name, role: 'admin', via: 'first-run' },
      });
      return made!.id;
    });
    return reply.status(201).send({ id, username: b.username, name: b.name, role: 'admin' });
  });

  // What the installer needs to know to put the other PCs on the network (read only; docs/23 §4). It changes nothing: service.env is still the installer's file.
  app.get('/setup/network', admin, async () => {
    const config = loadConfig();
    const loopbackOnly = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
    const https = !!config.tlsCert;
    const allowed = new Set(config.allowedHosts);
    const addresses = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter((i) => i.family === 'IPv4' && !i.internal && isPrivateV4(i.address))
      .map((i) => i.address);
    return {
      port: config.port,
      listening: config.host,
      answersOtherPcs: !loopbackOnly,
      https,
      allowedHosts: config.allowedHosts,
      addresses: [...new Set(addresses)].map((address) => ({
        address,
        url: `${https ? 'https' : 'http'}://${address}:${config.port}`,
        allowed: allowed.has(address),
      })),
    };
  });
}
