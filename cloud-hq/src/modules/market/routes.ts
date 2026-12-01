import { AppError } from '@pos/core/errors';
import { parse } from '@pos/core/validate';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mimeOfStored, STORED_NAME } from '../catalog/images';
import { onlineReport } from './reports';
import { isDriverUser, listDrivers, makeDriver, ordersOfDriver, reportOrder, setDriverActive } from './drivers';
import {
  acceptOrder,
  cancelOrderOfCustomer,
  createZone,
  enrolMarket,
  feed,
  issueLinkCode,
  linkStatus,
  listOrdersForStaff,
  listZones,
  orderForStaff,
  orderOfCustomer,
  ordersOfCustomer,
  placeOrder,
  productsPage,
  revokeLink,
  updateZone,
} from './service';

const LIMIT = { max: 10, timeWindow: '1 minute' };
const id = z.coerce.number().int().min(1);

const zoneBody = z.object({
  name: z.string().trim().min(1).max(80),
  branchId: z.number().int().min(1),
  feeLbp: z.number().int().min(0).max(100_000_000),
  minOrderLbp: z.number().int().min(0).max(1_000_000_000),
  active: z.boolean().optional(),
});
const zonePatch = zoneBody.partial();

const orderBody = z.object({
  customer: z.object({
    id: z.number().int().min(1),
    name: z.string().trim().min(1).max(100),
    phone: z.string().trim().min(5).max(40),
  }),
  zoneId: z.number().int().min(1),
  address: z.string().trim().min(3).max(300),
  note: z.string().trim().max(300).optional(),
  lines: z
    .array(z.object({ productId: z.number().int().min(1), qty: z.string().max(12) }))
    .min(1)
    .max(100),
});
const customerQuery = z.object({ customerId: id });

/**
 * The online shop at HQ (docs/22-marketplace.md). Two kinds of caller, never mixed: the marketplace program with its own token (`/market/*`; only
 * `/market/enrol` is open, and the one-time code is its credential) and HQ's own staff (`/online/*`, their sign-in and role).
 */
export default async function marketRoutes(app: FastifyInstance) {
  const db = app.database;
  const market = { preHandler: app.marketOnly };
  const view = { preHandler: app.requireStaff('viewer') };
  const catalog = { preHandler: app.requireStaff('catalog') };
  const admin = { preHandler: app.requireStaff('admin') };

  // ---------------------------------------------------------------- the marketplace program

  app.post('/market/enrol', { config: { rateLimit: LIMIT } }, async (req) => {
    const { code } = parse(z.object({ code: z.string().trim().min(6).max(24) }), req.body);
    return db.tx((tx) => enrolMarket(tx, code));
  });

  app.get('/market/feed', market, async () => feed(db));

  app.get('/market/products', market, async (req) => {
    const q = parse(
      z.object({ after: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(1000).default(500) }),
      req.query,
    );
    return productsPage(db, q.after, q.limit);
  });

  // A picture by the name made from its content. Only names of that one shape are served, never a path.
  app.get('/market/pictures/:name', market, async (req, reply) => {
    const { name } = parse(z.object({ name: z.string().max(60) }), req.params);
    const mime = STORED_NAME.test(name) ? mimeOfStored(name) : null;
    if (!mime) throw new AppError(404, 'NOT_FOUND', 'No such picture');
    let bytes: Buffer;
    try {
      bytes = await readFile(join(app.uploadsDir, name));
    } catch {
      throw new AppError(404, 'NOT_FOUND', 'No such picture');
    }
    return reply.header('Cache-Control', 'private, max-age=31536000, immutable').type(mime).send(bytes);
  });

  app.post('/market/orders', { ...market, bodyLimit: 64 * 1024 }, async (req, reply) => {
    const header = req.headers['idempotency-key'];
    const key = typeof header === 'string' ? header.trim() : '';
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key))
      throw new AppError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header (8 to 80 letters, digits, - or _), so a repeated request is one order',
      );
    const b = parse(orderBody, req.body);
    const done = await db.tx((tx) =>
      placeOrder(
        tx,
        key,
        {
          customerId: b.customer.id,
          customerName: b.customer.name,
          phone: b.customer.phone,
          zoneId: b.zoneId,
          address: b.address,
          note: b.note,
          lines: b.lines,
        },
        app.marketLimits,
      ),
    );
    return reply.status(done.replayed ? 200 : 201).send({ order: done.order, replayed: done.replayed });
  });

  app.get('/market/orders', market, async (req) => {
    const { customerId } = parse(customerQuery, req.query);
    return { data: await ordersOfCustomer(db, customerId) };
  });
  app.get('/market/orders/:id', market, async (req) => {
    const { customerId } = parse(customerQuery, req.query);
    return { order: await orderOfCustomer(db, parse(z.object({ id }), req.params).id, customerId) };
  });
  app.post('/market/orders/:id/cancel', market, async (req) => {
    const { customerId } = parse(customerQuery, req.query);
    const orderId = parse(z.object({ id }), req.params).id;
    return { order: await db.tx((tx) => cancelOrderOfCustomer(tx, orderId, customerId)) };
  });

  // ---------------------------------------------------------------- a branch (its own token, like every sync call)

  // The shop accepts an order. Decided here, so a customer cancelling and a shop accepting at the same moment cannot both win (docs/22 §9).
  app.post('/sync/online-orders/:id/accept', { preHandler: app.branchOnly }, async (req) => {
    const orderId = parse(z.object({ id }), req.params).id;
    return db.tx((tx) => acceptOrder(tx, req.branch.id, orderId));
  });

  // ---------------------------------------------------------------- HQ's staff

  app.get('/online/link', view, async () => linkStatus(db));
  app.post('/online/link/code', admin, async (req) => {
    const issued = await app.staffTx(req, (tx) => issueLinkCode(tx));
    return { code: issued.code, expiresAt: issued.expiresAt };
  });
  app.post('/online/link/revoke', admin, async (req, reply) => {
    await app.staffTx(req, (tx) => revokeLink(tx));
    return reply.status(204).send();
  });

  app.get('/online/zones', view, async () => ({ data: await listZones(db) }));
  app.post('/online/zones', catalog, async (req, reply) => {
    const b = parse(zoneBody, req.body);
    return reply.status(201).send(await app.staffTx(req, (tx) => createZone(tx, b)));
  });
  app.patch('/online/zones/:id', catalog, async (req) => {
    const b = parse(zonePatch, req.body);
    const zoneId = parse(z.object({ id }), req.params).id;
    return app.staffTx(req, (tx) => updateZone(tx, zoneId, b));
  });

  // ---- drivers (docs/22 §10)
  app.get('/online/drivers', view, async () => ({ data: await listDrivers(db) }));
  app.post('/online/drivers', admin, async (req, reply) => {
    const b = parse(z.object({ employeeId: z.number().int().min(1), branchId: z.number().int().min(1) }), req.body);
    return reply.status(201).send(await app.staffTx(req, (tx) => makeDriver(tx, b)));
  });
  app.patch('/online/drivers/:id', admin, async (req) => {
    const { active } = parse(z.object({ active: z.boolean() }), req.body);
    const driverId = parse(z.object({ id }), req.params).id;
    return app.staffTx(req, (tx) => setDriverActive(tx, driverId, active));
  });

  // The driver's own page: an employee account that is a driver sees what is out with him and reports how each order ended. Nothing of another driver's.
  const driver = { preHandler: app.requireStaff('self') };
  app.get('/driver/orders', driver, async (req) => ordersOfDriver(db, req.staff.id));
  app.get('/driver/me', driver, async (req) => ({ isDriver: await isDriverUser(db, req.staff.id) }));
  app.post('/driver/orders/:id/report', driver, async (req) => {
    const orderId = parse(z.object({ id }), req.params).id;
    const b = parse(
      z.object({
        outcome: z.enum(['delivered', 'failed']),
        cashLbp: z.number().int().min(0).max(1_000_000_000).optional(),
        reason: z.string().trim().max(300).optional(),
      }),
      req.body,
    );
    return app.staffTx(req, (tx) => reportOrder(tx, req.staff.id, orderId, b));
  });

  // What the online shop did in a period (placed days), by shop, area and driver (docs/22 §11). Aggregates only: no customer's name, phone or address.
  app.get('/online/reports', view, async (req) => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a day such as 2026-12-01');
    const q = parse(z.object({ from: day, to: day }), req.query);
    if (q.from > q.to) throw new AppError(400, 'VALIDATION', 'The first day is after the last');
    return onlineReport(db, q.from, q.to);
  });

  app.get('/online/orders', view, async (req) => {
    const q = parse(
      z.object({
        status: z.enum(['placed', 'accepted', 'ready', 'out_for_delivery', 'delivered', 'failed', 'cancelled']).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      req.query,
    );
    return { data: await listOrdersForStaff(db, q) };
  });
  app.get('/online/orders/:id', view, async (req) => ({ order: await orderForStaff(db, parse(z.object({ id }), req.params).id) }));
}
