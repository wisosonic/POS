import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import authPlugin from './auth/plugin';
import { BackupService, type BackupSettings } from './backup/service';
import backupRoutes from './modules/backup/routes';
import authRoutes, { meRoute } from './auth/routes';
import { loadConfig } from './config';
import type { Database } from '@pos/core/adapter';
import { createSqliteDatabase } from './db/drivers/sqlite';
import { openDatabase, type Db } from './db/open';
import { AppError, errorHandler, notFoundHandler, problem } from './errors';
import { windowsSpoolerPrinter, type ReceiptPrinter } from './modules/printing/driver';
import auditRoutes from './modules/audit/routes';
import { STORED_NAME, mimeOfStored } from './modules/catalog/images';
import lookupRoutes from './modules/catalog/lookups';
import barcodeRoutes from './modules/catalog/barcodes';
import productRoutes from './modules/catalog/products';
import expenseRoutes from './modules/expenses/routes';
import serviceRoutes from './modules/services/routes';
import inventoryRoutes from './modules/inventory/routes';
import customerRoutes from './modules/customers/routes';
import holdRoutes from './modules/holds/routes';
import purchaseRoutes from './modules/purchases/routes';
import returnRoutes from './modules/returns/routes';
import registerRoutes from './modules/registers/routes';
import walletRoutes from './modules/wallets/routes';
import reportRoutes from './modules/reports/routes';
import saleRoutes from './modules/sales/routes';
import rateRoutes from './modules/settings/rates';
import setupRoutes from './modules/setup/routes';
import terminalRoutes from './modules/terminals/routes';
import { TillWatch } from './modules/terminals/watch';
import agentRoutes from './modules/printing/agentRoutes';
import { EventBus, eventsFor } from './events/bus';
import { TopicVersions } from './events/versions';
import pingRoutes from './modules/ping/routes';
import { ReportRunner } from './modules/reports/runner';
import { SyncAgent } from './modules/sync/agent';
import { checkRequest } from './modules/sync/join';
import { restoreFromHq } from './modules/sync/restore';
import { ensureInstanceId } from './modules/sync/service';
import { assertSaleBranch } from './modules/branch/kind';
import deliveryRoutes from './modules/deliveries/routes';
import attendanceRoutes from './modules/attendance/routes';
import requestRoutes from './modules/requests/routes';
import onlineOrderRoutes from './modules/onlineOrders/routes';
import transferRoutes from './modules/transfers/routes';
import { runControl } from './modules/sync/control';
import { buildStatusReport, sendStatus } from './modules/sync/status';
import { fetchMissingImages } from './modules/sync/images';
import { pullOnce } from './modules/sync/down';
import { pushOnce } from './modules/sync/up';
import syncRoutes from './modules/sync/routes';
import { AGENT_HEADER, TERMINAL_HEADER, resolveAgent, resolveTerminal, type Terminal } from './modules/terminals/service';
import settingsRoutes from './modules/settings/routes';
import userRoutes from './modules/users/routes';

export type BuildOptions = {
  /** The SQLite file, or, when `database` is given, the folder the program keeps its own files beside (pictures). */
  databasePath: string;
  /**
   * An already connected database on PostgreSQL or MySQL/MariaDB (`connectDatabase`, docs/25). Without it the program opens `databasePath` as SQLite.
   * The app closes it on `close()`. Backups of such a database are not made by this program yet (use the engine's own tools).
   */
  database?: Database;
  logger?: boolean;
  /** Where log lines go instead of the console. Used by the test that proves no secret reaches the log. */
  logStream?: { write(line: string): void };
  jwtSecret?: string;
  /** Per-IP rate limits on /auth/*. On in production, off by default elsewhere (account lockout still applies). */
  rateLimit?: boolean;
  /** The receipt printer. Defaults to the Windows print spooler. */
  printer?: ReceiptPrinter;
  /** Backup settings. Anything left out comes from the environment (BACKUP_DIR and friends). */
  backup?: Partial<BackupSettings>;
  /** Called when a restore needs the server to stop and start again. The entry point exits; tests leave it out. */
  restart?: () => void;
  /** Where product pictures are kept. Defaults to UPLOADS_DIR, then an `uploads` folder beside the database. */
  uploadsDir?: string;
  /** The built web app to serve (apps/web/dist). Defaults to the WEB_DIST environment variable. Nothing is served without it. */
  webDist?: string;
  /** Serve over HTTPS with this certificate and key (PEM text). Defaults to the files named by TLS_CERT and TLS_KEY. */
  tls?: { cert: string | Buffer; key: string | Buffer };
  /**
   * Where the heavy reports run. By default in a worker thread with its own read-only connection, so a report over years of sales
   * cannot hold up a sale. `{ worker: false }` runs them on the server's own thread (tests, which cannot load TypeScript in a worker).
   */
  reports?: { worker?: boolean; execArgv?: string[]; timeoutMs?: number };
  /**
   * The loop that keeps this branch in touch with HQ (modules/sync/agent.ts). It does nothing until an admin connects the branch to HQ.
   * `{ enabled: false }` (tests) never starts it; the intervals can be shortened to watch an outage and a recovery.
   */
  sync?: {
    enabled?: boolean;
    intervalMs?: number;
    /** Pull HQ's changes even when its ping says nothing is new, this often (default 60 s). */
    safetyPullMs?: number;
    backoffMs?: [number, number];
    refusedRetryMs?: number;
    idleMs?: number;
    /** How many rows travel to HQ in one batch (default 200). Small in tests, to watch a backlog being sent in pieces. */
    batchSize?: number;
    /** Replaces `fetch` for every call to HQ: a test makes the connection fail or lose answers. */
    fetchImpl?: typeof fetch;
    /** How often the branch tells HQ what it holds, for the daily comparison (default 30 minutes). */
    controlEveryMs?: number;
    /** How often the branch tells HQ what its tills are doing, for the owner's board (default 15 seconds, docs/21). */
    statusEveryMs?: number;
    /**
     * Refuse to connect a branch that has a catalog of its own (default true). Tests that connect the seeded test branch switch it off; the
     * test of the gate itself leaves it on.
     */
    catalogGate?: boolean;
  };
};

/**
 * The API. The database must already be migrated (see db/migrate.ts). The app owns its connection and closes it on `close()`.
 * Only this process may write to the SQLite file.
 */
export async function buildApp(options: BuildOptions): Promise<FastifyInstance> {
  const config = loadConfig({ ...process.env, ...(options.jwtSecret ? { JWT_SECRET: options.jwtSecret } : {}) });
  if (options.database?.engine === 'sqlite')
    throw new Error('buildApp opens SQLite itself from databasePath; `database` is for PostgreSQL and MySQL/MariaDB');
  // SQLITE-ONLY: the raw handle serves the backup and restore code and the reports worker; on another engine there is none.
  const db = options.database ? (undefined as unknown as Db) : openDatabase(options.databasePath);

  const tls =
    options.tls ?? (config.tlsCert && config.tlsKey ? { cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) } : undefined);
  const app = Fastify({
    logger: options.logger ? (options.logStream ? { stream: options.logStream } : true) : false,
    trustProxy: false,
    ...(tls ? { https: tls } : {}),
  }) as unknown as FastifyInstance; // the https server type differs only in the server it holds
  app.decorate('tls', !!tls);
  app.decorate('catalogGate', options.sync?.catalogGate !== false);
  const registeredRoutes: { method: string; url: string }[] = [];
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) registeredRoutes.push({ method, url: route.url });
  });
  app.decorate('registeredRoutes', registeredRoutes);
  app.decorate('uploadsDir', resolve(options.uploadsDir ?? config.uploadsDir ?? join(dirname(options.databasePath), 'uploads')));
  app.addHook('onClose', async () => {
    if (options.database) await options.database.close?.();
    else db.close();
  });

  // The built web app is served by this same server when it exists (see the end of this function).
  const webRoot = options.webDist ?? config.webDist;
  const serveWeb = !!webRoot && existsSync(resolve(webRoot, 'index.html'));

  app.setErrorHandler(errorHandler);
  // A page address such as /products belongs to the web app's router: answer with the app, not a 404. The API keeps its JSON 404s.
  app.setNotFoundHandler((req, reply) => {
    if (serveWeb && req.method === 'GET' && !req.url.startsWith('/api/') && (req.headers.accept ?? '').includes('text/html'))
      return reply.type('text/html').header('Cache-Control', 'no-cache').sendFile('index.html');
    return notFoundHandler(req, reply);
  });

  // Only answer to this PC's own names. A web page on the internet can point its own name at 127.0.0.1 ("DNS rebinding") and
  // then talk to this server from the shop's browser; its requests carry that foreign name in Host and Origin.
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', ...config.allowedHosts]);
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

  // A record id in an address is a whole number: anything else is no record (404), and a NUL character in an address or query is
  // not text anyone typed (400). Both would otherwise reach the database (PostgreSQL refuses a NaN or a NUL as a parameter: a 500).
  app.addHook('preValidation', async (req, reply) => {
    const bad = (status: number, code: string, detail: string) =>
      reply
        .status(status)
        .type('application/problem+json')
        .send(problem(status, code, detail));
    // (The pictures route answers 404 for any name it did not make and never reaches the database, so it keeps its own answer.)
    if (req.url.includes('%00') && !req.url.startsWith('/uploads/'))
      return bad(400, 'VALIDATION', 'The request holds a character that is not allowed');
    const params = (req.params ?? {}) as Record<string, unknown>;
    for (const key of ['id', 'productId', 'ref'])
      if (typeof params[key] === 'string' && !/^\d{1,15}$/.test(params[key] as string)) return bad(404, 'NOT_FOUND', 'Not found');
  });

  // The API serves private data: never cache it. Nothing may be sniffed into another content type, framed by another
  // page, or loaded from anywhere but this server. (The web app's own files set their own caching below.)
  app.addHook('onSend', async (req, reply) => {
    void reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'DENY')
      .header('Referrer-Policy', 'no-referrer')
      .header('Cross-Origin-Opener-Policy', 'same-origin')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()')
      .header(
        'Content-Security-Policy',
        // Styles allow inline because React writes style="" attributes; scripts allow only this server's own files.
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; " +
          "font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      );
    if (req.url.startsWith('/api/')) void reply.header('Cache-Control', 'no-store');
    // Over HTTPS the browser is told to keep using it.
    if (tls) void reply.header('Strict-Transport-Security', 'max-age=31536000');
  });

  if (options.rateLimit ?? config.production) await app.register(rateLimit, { global: false });
  await app.register(authPlugin, { db, jwtSecret: config.jwtSecret });
  app.decorate('dbPath', resolve(options.databasePath));
  app.decorate('database', options.database ?? createSqliteDatabase(db));
  // Which database this is (docs/24 §3): made the first time it runs, sent to HQ with every call. A restore tool clears it, so a database put back from a backup
  // is a NEW identity and HQ will not take its facts until an admin replaces the server.
  await ensureInstanceId(app.database);
  // While this branch's history is being restored from HQ (or HQ does not recognise this database) it records NOTHING: a sale made now would take an id HQ
  // already holds. Only what is listed here still works; every other route that changes something is refused, so a route added later is refused until someone
  // decides it may stay open (an allow-list, never a deny-list).
  const RESTORE_OPEN = [
    '/api/v1/auth',
    '/api/v1/sync',
    '/api/v1/setup',
    '/api/v1/settings',
    '/api/v1/users',
    '/api/v1/terminals',
    '/api/v1/backups',
    '/api/v1/agent',
  ];
  app.addHook('onRequest', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    const path = req.url.split('?')[0]!;
    if (!path.startsWith('/api/v1/') || RESTORE_OPEN.some((p) => path === p || path.startsWith(p + '/'))) return;
    const row = await app.database.one<{ s: string | null }>('SELECT restore_state AS s FROM sync_control WHERE id = 1');
    if (row?.s)
      throw new AppError(
        409,
        'RESTORE_IN_PROGRESS',
        row.s === 'blocked'
          ? 'HQ does not recognise this server as the one this branch used before, so it cannot record anything. An HQ admin has to replace this branch’s server (Settings > HQ link says more).'
          : row.s === 'failed'
            ? 'The restore of this branch’s history from HQ failed, so this server cannot be used. Install a fresh server and replace this branch again (Settings > HQ link says why).'
            : 'This branch’s history is being restored from HQ. Nothing can be recorded until that has finished (Settings > HQ link shows how far it is).',
      );
  });
  // What changed (docs/14 §3): when a request that changed something succeeds, an event is published; the ping's counters and the sync loop read them.
  // This happens after the answer has gone, so it can never delay or fail a sale.
  const events = new EventBus();
  app.decorate('events', events);
  app.decorate('versions', new TopicVersions(events)); // what `GET /ping` reports (docs/14)
  app.decorate('tillWatch', new TillWatch()); // when each till last answered (docs/21)
  const reports = new ReportRunner({ databasePath: options.databasePath, database: app.database, ...options.reports });
  app.decorate('reports', reports);
  const sync = new SyncAgent({
    db: app.database,
    onChange: () => events.publish('sync.changed'),
    pull: (link, signal) => pullOnce(app.database, link, { fetchImpl: options.sync?.fetchImpl, signal }),
    control: (link, signal) => runControl(app.database, link, { fetchImpl: options.sync?.fetchImpl, signal }),
    status: async (link, signal) =>
      sendStatus(
        link,
        await buildStatusReport({
          db: app.database,
          watch: app.tillWatch,
          backups: app.backups,
          startedAt: Date.now() - Math.round(process.uptime() * 1000),
        }),
        {
          fetchImpl: options.sync?.fetchImpl,
          signal,
        },
      ),
    fetchImages: (link, signal) => fetchMissingImages(app.database, link, app.uploadsDir, { fetchImpl: options.sync?.fetchImpl, signal }),
    restore: (link, signal) => restoreFromHq(app.database, link, { fetchImpl: options.sync?.fetchImpl, signal }),
    markBlocked: async () => {
      await app.database.run("UPDATE sync_control SET restore_state = 'blocked' WHERE id = 1 AND restore_state IS NULL");
      events.publish('sync.changed');
    },
    checkRequest: (signal) =>
      checkRequest(app.database, {
        catalogGate: options.sync?.catalogGate !== false,
        fetchImpl: options.sync?.fetchImpl,
        signal,
        onConnected: () => sync.nudge(),
      }),
    onPulled: (tables) => {
      if (tables.includes('exchange_rates')) events.publish('rate.changed');
      if (
        tables.some((t) =>
          [
            'incoming_shipments',
            'incoming_shipment_items',
            'pick_lists',
            'pick_list_items',
            'request_status',
            'expected_deliveries',
            'expected_delivery_items',
          ].includes(t),
        )
      )
        events.publish('stock.changed'); // stock is on the way, or there is something to pick, or a request moved
      if (tables.some((t) => ['categories', 'brands', 'units', 'suppliers', 'products'].includes(t))) events.publish('catalog.changed');
      if (tables.some((t) => t === 'online_orders' || t === 'online_order_items')) events.publish('orders.changed'); // a new order, or the customer cancelled one
    },
    push: (link, signal) =>
      pushOnce(app.database, link, { fetchImpl: options.sync?.fetchImpl, batchSize: options.sync?.batchSize, signal }),
    ...options.sync,
  });
  // A sale (or anything that moves stock or a register) is worth sending now, not at the next round.
  events.tap((e) => {
    if (e.type === 'sale.completed' || e.type === 'stock.changed' || e.type === 'register.updated') sync.nudgeSoon();
  });
  app.decorate('sync', sync);
  app.addHook('onReady', async () => {
    if (options.sync?.enabled !== false) sync.start();
  });
  // `preClose`, not `onClose`: the loop is waiting on timers and the network, and the server must not wait for it (docs: CLAUDE.md pitfalls).
  app.addHook('preClose', async () => sync.stop());
  app.addHook('onClose', async () => reports.close());
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions?.url;
    if (!route?.startsWith('/api/v1/')) return;
    for (const type of eventsFor(req.method, route.slice('/api/v1'.length), reply.statusCode)) events.publish(type);
  });
  // Which till sent this request (docs/11 §3.4). Routes that need a register session or a warehouse use it as a preHandler.
  app.decorateRequest('terminal', undefined as unknown as Terminal);
  // The print agent on a till PC signs in with its own token (never a user's): it may only fetch and report its terminal's print jobs.
  app.decorate('agentOnly', async (req: FastifyRequest) => {
    const raw = req.headers[AGENT_HEADER];
    req.terminal = await resolveAgent(app.database, typeof raw === 'string' && raw ? raw : undefined);
  });
  app.decorate('withTerminal', async (req: FastifyRequest) => {
    await assertSaleBranch(app.database); // a stock branch (a warehouse) has no tills
    const raw = req.headers[TERMINAL_HEADER];
    req.terminal = await resolveTerminal(app.database, typeof raw === 'string' && raw ? raw : undefined);
    app.tillWatch.heardFrom(req.terminal.code);
  });
  app.decorate('requestRestart', options.restart ?? (() => undefined));
  app.decorate('printer', options.printer ?? windowsSpoolerPrinter);
  app.decorate(
    'backups',
    new BackupService(
      db,
      {
        // SQLite: its online copy (a file). PostgreSQL and MySQL/MariaDB: the program writes the rows itself (backup/logicalBackup.ts, docs/25 §5).
        dir: config.backupDir,
        copyDir: config.backupCopyDir,
        passphrase: config.backupPassphrase,
        uploadsDir: app.uploadsDir,
        at: config.backupAt,
        keep: config.backupKeep,
        // Like the reports: a thread of its own in the running server, on the server's thread in tests (vitest cannot load TypeScript in a worker).
        verifyOffThread: options.reports?.worker !== false,
        ...options.backup,
      },
      app.log,
      undefined,
      options.database,
    ),
  );
  app.addHook('onClose', async () => {
    app.backups.stop();
  });

  await app.register(
    async (api) => {
      api.get('/healthz', async () => ({ status: 'ok' }));
      api.get('/readyz', async () => {
        const row = await app.database.one<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1');
        return { status: 'ready', schema: row?.name ?? null };
      });

      await api.register(authRoutes, { prefix: '/auth' });
      meRoute(api);
      await api.register(userRoutes);
      await api.register(settingsRoutes);
      await api.register(auditRoutes);
      await api.register(productRoutes);
      await api.register(barcodeRoutes);
      await api.register(lookupRoutes);
      await api.register(expenseRoutes);
      await api.register(inventoryRoutes);
      await api.register(serviceRoutes);
      await api.register(rateRoutes);
      await api.register(customerRoutes);
      await api.register(terminalRoutes);
      await api.register(setupRoutes); // first run: the first admin, from the server PC only (docs/23)
      await api.register(agentRoutes);
      await api.register(syncRoutes);
      await api.register(pingRoutes);
      await api.register(registerRoutes);
      await api.register(walletRoutes);
      await api.register(saleRoutes);
      await api.register(returnRoutes);
      await api.register(holdRoutes);
      await api.register(purchaseRoutes);
      await api.register(transferRoutes);
      await api.register(requestRoutes);
      await api.register(onlineOrderRoutes);
      await api.register(deliveryRoutes);
      await api.register(attendanceRoutes);
      await api.register(reportRoutes);
      await api.register(backupRoutes);
    },
    { prefix: '/api/v1' },
  );

  // Product pictures. Public on purpose: an <img> cannot send a sign-in, and a picture of a packet of biscuits is not a secret.
  // Only names of the one shape the server itself makes (24 hex digits and a picture extension) are served, so nothing else
  // in or near this folder (a saved web page, a stray file, a path with ".." in it) can ever be reached. The name is made
  // from the picture's content, so a given name never changes: it can be cached for good.
  app.get('/uploads/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    const mime = STORED_NAME.test(file) ? mimeOfStored(file) : null;
    if (!mime) return notFoundHandler(req, reply);
    try {
      const bytes = await readFile(join(app.uploadsDir, file));
      return reply
        .type(mime)
        .header('Cache-Control', 'public, max-age=31536000, immutable')
        .header('Content-Disposition', 'inline')
        .send(bytes);
    } catch {
      return notFoundHandler(req, reply);
    }
  });

  // The till's browser loads the web app from this same server (one process, one address). Hashed asset files never change,
  // so they are cached for good; the page itself is always re-checked so an update shows up at once.
  if (serveWeb) {
    await app.register(fastifyStatic, {
      root: resolve(webRoot!),
      wildcard: false,
      setHeaders(res, path) {
        const immutable = /[\\/]assets[\\/]/.test(path);
        void res.header('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }

  return app;
}
