import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import type { Database } from '@pos/core/adapter';
import { AppError, errorHandler, notFoundHandler, problem } from '@pos/core/errors';
import { openDatabase } from '@pos/core/open';
import { createSqliteDatabase } from '@pos/core/sqlite';
import { dirname, join, resolve } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import catalogRoutes from './modules/catalog/routes';
import customerRoutes from './modules/customers/routes';
import { customerOfToken, type Customer } from './modules/customers/service';
import { HqClient } from './modules/hq/client';
import { CatalogPuller } from './modules/hq/pull';
import orderRoutes from './modules/orders/routes';
import { ProofOfWork } from './modules/security/pow';
import { BackupService, type BackupSettings } from './backup/service';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every route that was registered. The security test uses it to prove which ones answer an anonymous request. */
    registeredRoutes: { method: string; url: string }[];
    database: Database;
    /** The way to HQ (the narrow market API, with this program's token). */
    hq: HqClient;
    /** Pulls HQ's published catalog into the shop's own copy. */
    puller: CatalogPuller;
    /** The shop's own backups (docs/25 §5): a daily file of its rows. */
    backups: BackupService;
    /** Where pictures fetched from HQ are kept. */
    picturesDir: string;
    /** The sign-up puzzle (docs/22 §11). */
    pow: ProofOfWork;
    /** preHandler: a signed-in customer (`Authorization: Bearer`). Sets `request.customer` and `request.sessionToken`. */
    customerOnly: (req: FastifyRequest) => Promise<void>;
  }
  interface FastifyRequest {
    customer: Customer;
    sessionToken: string;
  }
}

export type MarketOptions = {
  /** The SQLite file, or, when `database` is given, the folder the shop keeps its own files beside (pictures). */
  databasePath: string;
  /** An already connected database on PostgreSQL or MySQL/MariaDB (`connectDatabase`, docs/25). Without it the shop opens `databasePath` as SQLite. The shop closes it on `close()`. */
  database?: Database;
  hqUrl: string;
  hqToken?: string;
  allowedHosts?: string[];
  logger?: boolean;
  logStream?: { write(line: string): void };
  /** Per-address limits on the open doors. On in production, off by default elsewhere. */
  rateLimit?: boolean;
  production?: boolean;
  webDist?: string;
  picturesDir?: string;
  /** Seconds between pulls of HQ's catalog. 0 = no timer (tests pull by hand through `app.puller.tick()`). */
  pullSeconds?: number;
  trustProxy?: boolean;
  /** Leading zero bits of the sign-up puzzle. 0 (the default here) turns it off; the program's entry point asks for 16. */
  powBits?: number;
  /** Backups of the shop's database. Without `dir` there are none. `schedule: false` leaves out the daily timer (tests take one by hand). */
  backup?: BackupSettings & { schedule?: boolean };
};

/**
 * The online shop's server (docs/22-marketplace.md). It is the part the public reaches, so every route except the listed open doors asks for a
 * customer's sign-in; `tests/security.test.ts` lists the routes and fails for any other that answers an anonymous request.
 */
export async function buildMarket(options: MarketOptions): Promise<FastifyInstance> {
  if (options.database?.engine === 'sqlite')
    throw new Error('buildMarket opens SQLite itself from databasePath; `database` is for PostgreSQL and MySQL/MariaDB');
  // SQLITE-ONLY: the raw handle exists only on SQLite; another engine has none.
  const db = options.database ? undefined : openDatabase(options.databasePath);
  const app = Fastify({
    logger: options.logger ? (options.logStream ? { stream: options.logStream } : true) : false,
    trustProxy: options.trustProxy ?? false,
    // an address, a name or a note is small: nothing here needs a big body
    bodyLimit: 64 * 1024,
  }) as unknown as FastifyInstance;
  const registeredRoutes: { method: string; url: string }[] = [];
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) registeredRoutes.push({ method, url: route.url });
  });
  app.decorate('registeredRoutes', registeredRoutes);
  const database = options.database ?? createSqliteDatabase(db!);
  app.decorate('database', database);
  app.decorate('hq', new HqClient(database, options.hqUrl, options.hqToken));
  app.decorate('pow', new ProofOfWork(options.powBits ?? 0));
  app.decorate('picturesDir', resolve(options.picturesDir ?? join(dirname(options.databasePath), 'pictures')));
  const puller = new CatalogPuller(database, app.hq, options.pullSeconds || 60, { warn: (o, m) => app.log.warn(o, m) });
  app.decorate('puller', puller);
  if (options.pullSeconds !== 0) puller.start();
  const backups = new BackupService(
    database,
    { at: '02:00', keep: 30, ...options.backup },
    { info: (o, m) => app.log.info(o, m), error: (o, m) => app.log.error(o, m) },
  );
  app.decorate('backups', backups);
  if (options.backup?.schedule !== false) backups.start();
  app.addHook('preClose', async () => {
    puller.stop();
    backups.stop();
  });
  app.addHook('onClose', async () => {
    if (options.database) await options.database.close?.();
    else db!.close();
  });
  app.setErrorHandler(errorHandler);

  const webRoot = options.webDist ? resolve(options.webDist) : undefined;
  const serveWeb = !!webRoot && existsSync(resolve(webRoot, 'index.html'));
  app.setNotFoundHandler((req, reply) => {
    if (serveWeb && req.method === 'GET' && !req.url.startsWith('/api/') && (req.headers.accept ?? '').includes('text/html'))
      return reply.type('text/html').header('Cache-Control', 'no-cache').sendFile('index.html');
    return notFoundHandler(req, reply);
  });

  // Only answer to this server's own names (and the configured public ones), so a web page elsewhere cannot point its own name at this address.
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', ...(options.allowedHosts ?? [])]);
  const hostOf = (value: string) => {
    try {
      return new URL(value.includes('://') ? value : `http://${value}`).hostname.toLowerCase();
    } catch {
      return null;
    }
  };
  app.addHook('onRequest', async (req, reply) => {
    const host = hostOf(req.headers.host ?? '');
    if (!host || !allowedHosts.has(host))
      return reply
        .status(403)
        .type('application/problem+json')
        .send(problem(403, 'HOST_NOT_ALLOWED', 'This server does not answer to that address'));
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const from = hostOf(origin);
      if (!from || !allowedHosts.has(from))
        return reply
          .status(403)
          .type('application/problem+json')
          .send(problem(403, 'ORIGIN_NOT_ALLOWED', 'Requests from other websites are not accepted'));
    }
  });
  app.addHook('onSend', async (req, reply) => {
    void reply.header('X-Content-Type-Options', 'nosniff').header('X-Frame-Options', 'DENY').header('Referrer-Policy', 'no-referrer');
    // Customers' passwords travel to this program: once it is in production it is only ever reached over HTTPS, and browsers are told to remember that.
    if (options.production) void reply.header('Strict-Transport-Security', 'max-age=31536000');
    void reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (req.url.startsWith('/api/')) {
      if (!reply.hasHeader('Cache-Control')) void reply.header('Cache-Control', 'no-store');
      if (!reply.hasHeader('Content-Security-Policy'))
        void reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      return;
    }
    // The storefront: its own files only (no inline script, no eval, no foreign origin: CLAUDE.md rule 22).
    void reply
      .header('Cross-Origin-Opener-Policy', 'same-origin')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
      );
  });

  // Every address gets a generous limit on everything; the open doors have their own, much tighter, limits (global: false only changes who gets the default).
  if (options.rateLimit ?? options.production) await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });

  app.decorateRequest('customer', undefined as unknown as Customer);
  app.decorateRequest('sessionToken', '');
  app.decorate('customerOnly', async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
    const customer = token ? await customerOfToken(database, token) : undefined;
    if (!customer) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in');
    req.customer = customer;
    req.sessionToken = token;
  });

  await app.register(
    async (api) => {
      await api.register(catalogRoutes);
      await api.register(customerRoutes);
      await api.register(orderRoutes);
    },
    { prefix: '/api/v1' },
  );
  if (serveWeb) {
    await app.register(fastifyStatic, {
      root: webRoot!,
      wildcard: false,
      setHeaders(res, path) {
        const immutable = /[\\/]assets[\\/]/.test(path);
        void res.header('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  return app;
}
