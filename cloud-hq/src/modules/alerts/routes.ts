import { AppError } from '@pos/core/errors';
import type { FastifyInstance } from 'fastify';
import { hqAudit } from '../branches/service';

/** The owner's alerts (docs/17 §5a): what is going on, whether messages are switched on, and a test message. */
export default async function alertRoutes(app: FastifyInstance) {
  app.get('/alerts', { preHandler: app.requireStaff('viewer') }, async () => app.alerts.list());

  // Sends one test message to the configured address. Audited without the address.
  app.post('/alerts/test', { preHandler: app.requireStaff('admin') }, async (req) => {
    if (!app.alerts.configured)
      throw new AppError(409, 'ALERTS_NOT_CONFIGURED', "No address is set for alert messages (ALERT_WEBHOOK_URL in HQ's service.env).");
    const result = await app.alerts.test();
    await app.staffTx(req, (tx) => hqAudit(tx, 'alerts.test', 'alerts', 0, { ok: result.ok }));
    if (!result.ok)
      throw new AppError(502, 'ALERT_NOT_DELIVERED', `The test message was not delivered: ${result.error ?? 'unknown reason'}.`);
    return { ok: true };
  });
}
