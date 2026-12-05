import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parse } from '../../util/validate';
import { writeAuditQ } from '../audit/service';
import { currentRateQ } from './context';

const createBody = z.object({
  rateLbpPerUsd: z.number().int().min(1).max(100_000_000),
  /** When the rate starts to apply. Defaults to now. Existing sales always keep the rate they were made at. */
  effectiveFrom: z.iso.datetime().optional(),
});

type Row = { id: number; rate_lbp_per_usd: number; effective_from: string; created_by: number | null; created_at: string };

const json = (r: Row) => ({
  id: r.id,
  rateLbpPerUsd: r.rate_lbp_per_usd,
  effectiveFrom: r.effective_from,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

export default async function rateRoutes(app: FastifyInstance) {
  const db = app.database;

  app.get('/exchange-rates/current', { preHandler: app.authenticate }, async () => {
    const rate = await currentRateQ(db);
    const row = (await db.one<{ effective_from: string }>(
      'SELECT effective_from FROM exchange_rates WHERE rate_lbp_per_usd = ? AND effective_from <= ? ORDER BY effective_from DESC LIMIT 1',
      [rate, new Date().toISOString()],
    ))!;
    return { rateLbpPerUsd: rate, effectiveFrom: row.effective_from };
  });

  app.get('/exchange-rates', { preHandler: app.requireRole('admin') }, async () => ({
    data: (await db.all<Row>('SELECT * FROM exchange_rates ORDER BY effective_from DESC, id DESC LIMIT 200')).map(json),
  }));

  app.post('/exchange-rates', { preHandler: app.requireRole('admin') }, async (req, reply) => {
    // Once this branch is connected to HQ the rate is set at HQ and comes down by itself (docs/12 §15); a second source would fight it.
    if (await db.one('SELECT 1 AS x FROM hq_link WHERE id = 1'))
      throw new AppError(
        409,
        'HQ_OWNS_RATES',
        'This branch is connected to HQ: the exchange rate is set at HQ and arrives here by itself.',
      );
    const b = parse(createBody, req.body);
    const before = await currentRateQ(db);
    const effectiveFrom = b.effectiveFrom ? new Date(b.effectiveFrom).toISOString() : new Date().toISOString();
    const id = await db.tx(async (tx) => {
      const newId = (await tx.one<{ id: number }>(
        'INSERT INTO exchange_rates (rate_lbp_per_usd, effective_from, created_by) VALUES (?, ?, ?) RETURNING id',
        [b.rateLbpPerUsd, effectiveFrom, req.auth.id],
      ))!.id;
      await writeAuditQ(tx, {
        userId: req.auth.id,
        action: 'exchange-rate.create',
        entity: 'exchange-rate',
        entityId: newId,
        before: { rateLbpPerUsd: before },
        after: { rateLbpPerUsd: b.rateLbpPerUsd, effectiveFrom },
      });
      return newId;
    });
    return reply.status(201).send(json((await db.one<Row>('SELECT * FROM exchange_rates WHERE id = ?', [id]))!));
  });
}
