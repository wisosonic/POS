import { AppError } from '@pos/core/errors';
import { parse } from '@pos/core/validate';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hqAudit } from '../branches/service';

/** The same rule as ALERT_WEBHOOK_URL in the settings file: a web address that starts with https://. */
const address = z
  .string()
  .trim()
  .min(12)
  .max(500)
  .refine((v) => {
    try {
      return new URL(v).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'The address must be a web address that starts with https://');

/** The owner's alerts (docs/17 §5a): what is going on, where messages go, and a test message. */
export default async function alertRoutes(app: FastifyInstance) {
  const admin = { preHandler: app.requireStaff('admin') };
  app.get('/alerts', { preHandler: app.requireStaff('viewer') }, async () => app.alerts.list());

  // Set where messages go from the screen (it wins over the settings file). The address is a secret: it is stored, never returned, never audited.
  app.put('/alerts/channel', { ...admin, bodyLimit: 4 * 1024 }, async (req) => {
    const b = parse(z.object({ url: address, format: z.enum(['json', 'text']).default('json') }), req.body);
    await app.staffTx(req, async (tx) => {
      await tx.run(
        `INSERT INTO alert_channel (id, url, format, updated_at) VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET url = excluded.url, format = excluded.format, updated_at = excluded.updated_at`,
        [b.url, b.format, new Date().toISOString()],
      );
      await hqAudit(tx, 'alerts.channel', 'alerts', 0, { format: b.format, host: new URL(b.url).host });
    });
    return app.alerts.list();
  });

  // Take the screen's address away: messages go to the settings file's address if there is one, else nowhere.
  app.delete('/alerts/channel', admin, async (req) => {
    await app.staffTx(req, async (tx) => {
      await tx.run('DELETE FROM alert_channel WHERE id = 1');
      await hqAudit(tx, 'alerts.channel-removed', 'alerts', 0);
    });
    return app.alerts.list();
  });

  // Sends one test message to the address in use. Audited without the address.
  app.post('/alerts/test', admin, async (req) => {
    if (!(await app.alerts.isConfigured()))
      throw new AppError(
        409,
        'ALERTS_NOT_CONFIGURED',
        'No address is set for alert messages (set one on the Overview page, or ALERT_WEBHOOK_URL in HQ’s settings file).',
      );
    const result = await app.alerts.test();
    await app.staffTx(req, (tx) => hqAudit(tx, 'alerts.test', 'alerts', 0, { ok: result.ok }));
    if (!result.ok)
      throw new AppError(502, 'ALERT_NOT_DELIVERED', `The test message was not delivered: ${result.error ?? 'unknown reason'}.`);
    return { ok: true };
  });
}
