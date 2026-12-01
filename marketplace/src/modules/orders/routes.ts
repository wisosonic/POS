import { parse } from '@pos/core/validate';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { passOn } from '../hq/client';
import { AppError } from '@pos/core/errors';

const ORDER_LIMIT = { max: 20, timeWindow: '1 minute' };
const id = z.coerce.number().int().min(1);

const orderBody = z.object({
  zoneId: z.number().int().min(1),
  address: z.string().trim().min(3).max(300),
  note: z.string().trim().max(300).optional(),
  lines: z
    .array(z.object({ productId: z.number().int().min(1), qty: z.string().trim().max(12) }))
    .min(1)
    .max(100),
});

/**
 * Orders (docs/22 §3): the shop keeps none. A customer's order is placed at HQ, which prices it, checks and holds the stock, and answers; the shop
 * only adds who is asking (from the sign-in, never from the request) and passes HQ's answer back. The customer's own `Idempotency-Key` is forwarded, so
 * a repeated tap or a retried request is one order.
 */
export default async function orderRoutes(app: FastifyInstance) {
  const mine = { preHandler: app.customerOnly };
  const hq = () => app.hq;

  app.post('/orders', { ...mine, config: { rateLimit: ORDER_LIMIT }, bodyLimit: 32 * 1024 }, async (req, reply) => {
    const header = req.headers['idempotency-key'];
    const key = typeof header === 'string' ? header.trim() : '';
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key))
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8 to 80 letters, digits, - or _)');
    const b = parse(orderBody, req.body);
    const answer = await hq().call<{ order: unknown; replayed: boolean }>('POST', '/market/orders', {
      headers: { 'Idempotency-Key': key },
      body: {
        customer: { id: req.customer.id, name: req.customer.name, phone: req.customer.phone },
        zoneId: b.zoneId,
        address: b.address,
        note: b.note,
        lines: b.lines,
      },
    });
    if (answer.status !== 200 && answer.status !== 201) passOn(answer);
    void app.puller.tick(); // what the order holds back shows in the catalog at once
    return reply.status(answer.status).send(answer.body);
  });

  app.get('/orders', mine, async (req) => {
    const answer = await hq().call<{ data: unknown[] }>('GET', `/market/orders?customerId=${req.customer.id}`);
    if (answer.status !== 200) passOn(answer);
    return answer.body;
  });

  app.get('/orders/:id', mine, async (req) => {
    const { id: orderId } = parse(z.object({ id }), req.params);
    const answer = await hq().call('GET', `/market/orders/${orderId}?customerId=${req.customer.id}`);
    if (answer.status !== 200) passOn(answer);
    return answer.body;
  });

  app.post('/orders/:id/cancel', mine, async (req) => {
    const { id: orderId } = parse(z.object({ id }), req.params);
    const answer = await hq().call('POST', `/market/orders/${orderId}/cancel?customerId=${req.customer.id}`, { body: {} });
    if (answer.status !== 200) passOn(answer);
    void app.puller.tick(); // the stock it held is free again
    return answer.body;
  });
}
