import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hasRole } from '../../auth/permissions';
import type { Queryable } from '../../db/adapter';
import { AppError, E } from '../../errors';
import { findReplayQ, hashRequest, rememberResponseQ, requireIdempotencyKey } from '../../util/idempotency';
import { milliToQty } from '../../util/qty';
import { nowIso } from '../../util/time';
import { parse } from '../../util/validate';
import { writeAuditQ } from '../audit/service';
import { refuseIfHqOwnsCatalogQ } from './hqOwned';

// Duplicate barcodes (US-34, the last milestone). The old data shares some barcodes between products, so the rule starts off.
// This is how they are cleaned up: a report of every shared barcode, re-coding a product (the product screen), merging
// products into one, and finally turning the rule on so the database refuses new duplicates (migration 0010).
// Only ACTIVE products count: the till only finds active ones, and a hidden product may keep an old code.

const MERGE_SCOPE = 'POST /products/merge';

const duplicates = async (q: Queryable) => {
  const codes = await q.all<{ barcode: string }>(
    `SELECT barcode FROM products WHERE active = 1 AND barcode <> '' GROUP BY barcode HAVING count(*) > 1 ORDER BY barcode`,
  );
  const out = [];
  for (const { barcode } of codes) {
    const members = await q.all<{
      id: number;
      name: string;
      price: number;
      currency: 'USD' | 'LBP';
      qty_milli: number;
      sold_lines: number;
      last_sold: string | null;
    }>(
      `SELECT p.id, p.name, p.price_minor AS price, p.currency,
              COALESCE((SELECT SUM(l.qty_milli) FROM stock_levels l WHERE l.product_id = p.id), 0) AS qty_milli,
              (SELECT count(*) FROM sale_items si WHERE si.product_id = p.id) AS sold_lines,
              (SELECT MAX(s.created_at) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.product_id = p.id) AS last_sold
       FROM products p WHERE p.active = 1 AND p.barcode = ? ORDER BY p.id`,
      [barcode],
    );
    out.push({
      barcode,
      products: members.map((m) => ({
        id: m.id,
        name: m.name,
        priceMinor: m.price,
        currency: m.currency,
        qty: milliToQty(m.qty_milli),
        soldLines: m.sold_lines,
        lastSoldAt: m.last_sold,
      })),
    });
  }
  return out;
};

const enforced = async (q: Queryable) =>
  (await q.one<{ on_: number }>('SELECT barcode_unique AS on_ FROM store_settings WHERE id = 1'))?.on_ === 1;

const status = async (q: Queryable) => {
  const groups = await duplicates(q);
  return {
    enforced: await enforced(q),
    duplicateGroups: groups.length,
    duplicateProducts: groups.reduce((n, g) => n + g.products.length, 0),
  };
};

const mergeBody = z.object({
  /** The product that stays. */
  keepId: z.number().int().positive(),
  /** The products folded into it. They must share its barcode. */
  retireIds: z.array(z.number().int().positive()).min(1).max(20),
});

export default async function barcodeRoutes(app: FastifyInstance) {
  const db = app.database;
  const manager = { preHandler: app.requireRole('manager') };

  app.get('/barcodes/status', manager, async () => status(db));

  app.get('/barcodes/duplicates', manager, async () => ({ data: await duplicates(db), ...(await status(db)) }));

  // Turn the rule on (once nothing is shared) or off. Off is for an admin only: it weakens a guarantee.
  app.post('/barcodes/enforce', manager, async (req) => {
    await refuseIfHqOwnsCatalogQ(db, 'the barcode rule (HQ keeps every barcode unique)');
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    if (!enabled && !hasRole(req.auth.role, 'admin')) throw E.forbidden();
    return db.tx(async (tx) => {
      if (enabled) {
        const left = await duplicates(tx);
        if (left.length > 0)
          throw new AppError(
            409,
            'DUPLICATES_REMAIN',
            `${left.length} barcode${left.length === 1 ? ' is' : 's are'} still shared by several products`,
            {
              duplicateGroups: left.length,
            },
          );
      }
      await tx.run('UPDATE store_settings SET barcode_unique = ? WHERE id = 1', [enabled ? 1 : 0]);
      await writeAuditQ(tx, {
        userId: req.auth.id,
        action: enabled ? 'barcodes.enforce.on' : 'barcodes.enforce.off',
        entity: 'settings',
        entityId: 1,
      });
      return status(tx);
    });
  });

  // Fold products that share a barcode into one. History is never rewritten (old sales keep pointing at the product they sold), so
  // the retired products are hidden, their stock is moved across as transfers, and their barcode is freed.
  app.post('/products/merge', manager, async (req, reply) => {
    await refuseIfHqOwnsCatalogQ(db, 'the product list');
    const key = requireIdempotencyKey(req);
    const b = parse(mergeBody, req.body);
    if (new Set(b.retireIds).size !== b.retireIds.length || b.retireIds.includes(b.keepId))
      throw E.validation('Each product may appear once, and the one that stays cannot be retired');
    const hash = hashRequest(b);
    const result = await db.tx(async (tx) => {
      const replay = await findReplayQ(tx, MERGE_SCOPE, key, hash);
      if (replay) return { ...replay, replay: true };

      const row = (id: number) =>
        tx.one<{ id: number; name: string; barcode: string; active: number }>(
          'SELECT id, name, barcode, active FROM products WHERE id = ?',
          [id],
        );
      const keep = await row(b.keepId);
      if (!keep) throw E.notFound('Product');
      if (keep.active !== 1) throw E.unprocessable('PRODUCT_INACTIVE', `"${keep.name}" is hidden, so it cannot be the one that stays`);
      if (keep.barcode === '') throw E.unprocessable('NOT_DUPLICATES', 'Only products that share a barcode can be merged');

      const moved: { id: number; name: string; qty: string }[] = [];
      const move = (productId: number, w: number, delta: number, refId: number, note: string) =>
        tx.run(
          `INSERT INTO stock_movements (product_id, warehouse_id, qty_milli_delta, reason, ref_type, ref_id, user_id, note) VALUES (?, ?, ?, 'transfer', 'merge', ?, ?, ?)`,
          [productId, w, delta, refId, req.auth.id, note],
        );
      const level = (productId: number, w: number, delta: number) =>
        tx.run(
          `INSERT INTO stock_levels (product_id, warehouse_id, qty_milli) VALUES (?, ?, ?)
           ON CONFLICT (product_id, warehouse_id) DO UPDATE SET qty_milli = stock_levels.qty_milli + excluded.qty_milli`,
          [productId, w, delta],
        );
      for (const id of b.retireIds) {
        const p = await row(id);
        if (!p) throw E.notFound('Product');
        if (p.active !== 1) throw E.unprocessable('PRODUCT_INACTIVE', `"${p.name}" is already hidden`);
        if (p.barcode !== keep.barcode)
          throw E.unprocessable('NOT_DUPLICATES', `"${p.name}" does not have the same barcode as "${keep.name}"`);
        let total = 0;
        const levels = await tx.all<{ w: number; q: number }>(
          'SELECT warehouse_id AS w, qty_milli AS q FROM stock_levels WHERE product_id = ? AND qty_milli <> 0',
          [id],
        );
        for (const l of levels) {
          await move(id, l.w, -l.q, keep.id, `Merged into "${keep.name}"`);
          await level(id, l.w, -l.q);
          await move(keep.id, l.w, l.q, id, `Merged from "${p.name}"`);
          await level(keep.id, l.w, l.q);
          total += l.q;
        }
        await tx.run(`UPDATE products SET active = 0, barcode = '', updated_at = ? WHERE id = ?`, [nowIso(), id]);
        moved.push({ id, name: p.name, qty: milliToQty(total) });
      }
      await tx.run('UPDATE products SET updated_at = ? WHERE id = ?', [nowIso(), keep.id]);
      await writeAuditQ(tx, {
        userId: req.auth.id,
        action: 'product.merge',
        entity: 'product',
        entityId: keep.id,
        after: { barcode: keep.barcode, kept: keep.name, retired: moved },
      });
      const body = { keepId: keep.id, barcode: keep.barcode, retired: moved, ...(await status(tx)) };
      await rememberResponseQ(tx, MERGE_SCOPE, key, hash, 200, body);
      return { statusCode: 200, body: body as unknown, replay: false };
    });
    if (result.replay) void reply.header('Idempotent-Replay', 'true');
    return reply.status(result.statusCode).send(result.body);
  });
}
