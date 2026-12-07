import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { connectDatabase } from '@pos/core/connect';
import { DbConfigError, describeDb, loadDbConfig, type DbConfig } from '@pos/core/dbconfig';
import { userTables } from '@pos/core/logical';
import type { Queryable } from '@pos/core/adapter';
import { AppError, E } from '@pos/core/errors';
import { parse } from '@pos/core/validate';
import { hashPassword } from '../../auth/password';
import { loadCentralConfig } from '../../config';
import { dbSettingsPath, writeDbSettings } from '../../db/settingsFile';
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

// Which database HQ uses (docs/25). The page may change it only while the server is brand new, like the first admin.
const databaseBody = z.object({
  engine: z.enum(['postgres', 'mysql']),
  host: z.string().trim().min(1).max(253),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  user: z.string().trim().min(1).max(128),
  password: z.string().max(256).default(''),
  name: z.string().trim().min(1).max(64),
  ssl: z.enum(['false', 'true', 'no-verify']).default('false'),
});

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

  // ---- Which database (docs/25, docs/23 §3): the same two refusals as the first admin, so a stranger can neither probe from the network nor change a used server.
  const mayChooseDatabase = async (req: FastifyRequest) => {
    if (!fromThisMachine(req))
      throw new AppError(
        403,
        'SETUP_FROM_HQ_MACHINE_ONLY',
        'The database can only be chosen on the HQ machine itself (http://127.0.0.1:4000, or an SSH tunnel to it).',
      );
    if (!(await noAccounts(db)))
      throw E.conflict('ALREADY_SET_UP', 'This HQ already has accounts, so its database can no longer be changed here.');
  };
  const toConfig = (b: z.infer<typeof databaseBody>): Extract<DbConfig, { engine: 'postgres' | 'mysql' }> => {
    try {
      return loadDbConfig(
        {
          DB_ENGINE: b.engine,
          DB_HOST: b.host,
          DB_PORT: b.port === undefined ? '' : String(b.port),
          DB_USER: b.user,
          DB_PASSWORD: b.password,
          DB_NAME: b.name,
          DB_SSL: b.ssl,
        },
        '',
      ) as Extract<DbConfig, { engine: 'postgres' | 'mysql' }>;
    } catch (err) {
      if (err instanceof DbConfigError) throw E.validation(err.message);
      throw err;
    }
  };
  /** Connect, run one statement, and say whether the database holds tables already. The password is taken out of any message. */
  const probe = async (config: ReturnType<typeof toConfig>): Promise<{ ok: true; empty: boolean } | { ok: false; message: string }> => {
    let target: Awaited<ReturnType<typeof connectDatabase>> | undefined;
    try {
      target = await Promise.race([
        connectDatabase(config),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`No answer from ${config.host}:${config.port} within 10 seconds.`)), 10_000).unref(),
        ),
      ]);
      await target.one('SELECT 1 AS ok');
      return { ok: true, empty: (await userTables(target, target.engine)).length === 0 };
    } catch (err) {
      let message = (err as Error).message || 'The connection failed.';
      if (config.password) message = message.split(config.password).join('***');
      return { ok: false, message: message.slice(0, 400) };
    } finally {
      await target?.close?.().catch(() => undefined);
    }
  };

  app.get('/setup/database', async (req) => {
    const config = loadCentralConfig();
    const may = fromThisMachine(req) && (await noAccounts(db));
    return { canChange: may, ...(may ? { database: describeDb(config.db), engine: config.db.engine } : {}) };
  });

  app.post('/setup/database/test', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } }, bodyLimit: 4 * 1024 }, async (req) => {
    await mayChooseDatabase(req);
    return probe(toConfig(parse(databaseBody, req.body)));
  });

  app.post('/setup/database', { config: { rateLimit: LIMIT }, bodyLimit: 4 * 1024 }, async (req, reply) => {
    await mayChooseDatabase(req);
    const b = parse(databaseBody, req.body);
    const config = toConfig(b);
    const result = await probe(config);
    if (!result.ok) throw E.validation(`The database could not be reached: ${result.message}`);
    if (!result.empty)
      throw E.conflict(
        'DATABASE_NOT_EMPTY',
        'This database already has tables. Make a new, empty database for this shop and use that one.',
      );
    writeDbSettings(dbSettingsPath(app.dbPath), {
      DB_ENGINE: b.engine,
      DB_HOST: b.host,
      DB_PORT: String(config.port),
      DB_USER: b.user,
      DB_PASSWORD: b.password,
      DB_NAME: b.name,
      DB_SSL: b.ssl,
    });
    app.log.info({ database: describeDb(config) }, 'database chosen on the first-run page; restarting');
    void reply.status(202).send({ restarting: true });
    setTimeout(() => app.requestRestart(), 500).unref();
  });
}
