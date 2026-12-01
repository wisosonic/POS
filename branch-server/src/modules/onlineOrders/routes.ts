import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../util/validate';
import {
  acceptOrder,
  deliverBody,
  deliverOrder,
  dispatchBody,
  dispatchMany,
  dispatchOrder,
  listDrivers,
  listRuns,
  runBody,
  failOrder,
  getOrder,
  listOrders,
  packBody,
  packOrder,
  reasonBody,
  rejectOrder,
  type State,
} from './service';

const STATES = ['open', 'new', 'accepted', 'ready', 'out_for_delivery', 'delivered', 'failed', 'cancelled'] as const;
const idParam = z.object({ id: z.coerce.number().int().min(1) });

/**
 * Online orders at the branch (docs/22 §9, P9b): a manager takes an order HQ sent, packs it, sends it out, and records the delivery (cash) or the failure.
 * All of it is manager-only: it moves stock and money. Recording the delivery needs a till with an open register, because the cash goes into it.
 */
export default async function onlineOrderRoutes(app: FastifyInstance) {
  const db = app.database;
  const manager = { preHandler: app.requireRole('manager') };
  const atTill = { preHandler: [app.requireRole('manager'), app.withTerminal] };
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;

  app.get('/online-orders', manager, async (req) => {
    const q = parse(
      z.object({ state: z.enum(STATES).default('open'), limit: z.coerce.number().int().min(1).max(200).default(100) }),
      req.query,
    );
    return listOrders(db, { state: q.state as State | 'open', limit: q.limit });
  });
  // Drivers and runs (P9c): who can take an order out, and what each run took and brought back. Fixed paths come before `/:id`.
  app.get('/drivers', manager, async () => ({ data: await listDrivers(db) }));
  app.get('/online-orders/runs', manager, async () => listRuns(db));
  app.post('/online-orders/runs', manager, async (req) => {
    const b = parse(runBody, req.body);
    return dispatchMany(db, req.auth.id, b.orderIds, b.driverId);
  });
  app.get('/online-orders/:id', manager, async (req) => getOrder(db, idOf(req)));
  app.post('/online-orders/:id/accept', manager, async (req) => acceptOrder(db, req.auth.id, idOf(req)));
  app.post('/online-orders/:id/pack', manager, async (req) => packOrder(db, req.auth.id, idOf(req), parse(packBody, req.body)));
  app.post('/online-orders/:id/dispatch', manager, async (req) =>
    dispatchOrder(db, req.auth.id, idOf(req), parse(dispatchBody, req.body ?? {}).driverId),
  );
  app.post('/online-orders/:id/deliver', atTill, async (req) =>
    deliverOrder(db, req.auth.id, req.terminal, idOf(req), parse(deliverBody, req.body ?? {}).cashCountedLbp),
  );
  app.post('/online-orders/:id/fail', manager, async (req) => failOrder(db, req.auth.id, idOf(req), parse(reasonBody, req.body).reason));
  app.post('/online-orders/:id/reject', manager, async (req) =>
    rejectOrder(db, req.auth.id, idOf(req), parse(reasonBody, req.body).reason),
  );
}
