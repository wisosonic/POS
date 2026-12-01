import { AppError } from '@pos/core/errors';
import { parse } from '@pos/core/validate';
import { toLbp } from '@pos/shared/money';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { STALE_MINUTES } from '../hq/pull';

// What the public sees of the catalog (docs/22 §2, §5): a read copy of what HQ publishes, filtered to the shop that serves the chosen area and to
// what that shop can supply right now. No cost, no supplier and no stock numbers other than "how much can be ordered".

/** Only names of this one shape are served or fetched, never a path (the same rule as HQ's pictures). */
const STORED_NAME = /^[0-9a-f]{24}\.(jpg|png|gif|webp|avif)$/;
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
const READ = { max: 240, timeWindow: '1 minute' };

type Meta = { rate_lbp_per_usd: number | null; lbp_rounding: number | null; pulled_at: string | null; attempted_at: string | null };

export default async function catalogRoutes(app: FastifyInstance) {
  const db = app.database;
  const limited = { config: { rateLimit: READ } };

  const meta = async () => {
    const m = (await db.one<Meta>('SELECT rate_lbp_per_usd, lbp_rounding, pulled_at, attempted_at FROM catalog_meta WHERE id = 1'))!;
    const stale = !m.pulled_at || Date.now() - Date.parse(m.pulled_at) > STALE_MINUTES * 60_000;
    return { rateLbpPerUsd: m.rate_lbp_per_usd, pulledAt: m.pulled_at, stale };
  };

  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/zones', limited, async () => {
    const zones = await db.all<{ id: number; name: string; fee_lbp: number; min_order_lbp: number; open: number }>(
      'SELECT id, name, fee_lbp, min_order_lbp, open FROM zones ORDER BY name',
    );
    return {
      data: zones.map((z) => ({ id: z.id, name: z.name, feeLbp: z.fee_lbp, minOrderLbp: z.min_order_lbp, open: z.open === 1 })),
      meta: await meta(),
    };
  });

  const zoneBranch = async (zoneId: number): Promise<number> => {
    const z = await db.one<{ branch_id: number }>('SELECT branch_id FROM zones WHERE id = ?', [zoneId]);
    if (!z) throw new AppError(404, 'ZONE_UNKNOWN', 'We do not deliver to that area');
    return z.branch_id;
  };

  app.get('/categories', limited, async (req) => {
    const { zone } = parse(z.object({ zone: z.coerce.number().int().min(1) }), req.query);
    const branch = await zoneBranch(zone);
    const rows = await db.all<{ id: number; name: string; n: number }>(
      `SELECT c.id, c.name, COUNT(*) AS n FROM categories c
         JOIN products p ON p.category_id = c.id
         JOIN product_branch pb ON pb.product_id = p.id AND pb.branch_id = ? AND pb.available_milli > 0
        GROUP BY c.id, c.name ORDER BY c.name`,
      [branch],
    );
    return { data: rows.map((r) => ({ id: r.id, name: r.name, count: r.n })) };
  });

  app.get('/catalog', limited, async (req) => {
    const q = parse(
      z.object({
        zone: z.coerce.number().int().min(1),
        q: z.string().trim().max(60).optional(),
        category: z.coerce.number().int().min(1).optional(),
        offset: z.coerce.number().int().min(0).max(100_000).default(0),
        limit: z.coerce.number().int().min(1).max(60).default(30),
      }),
      req.query,
    );
    const branch = await zoneBranch(q.zone);
    const m = await meta();
    const where = ['pb.available_milli > 0'];
    const params: (string | number)[] = [branch];
    if (q.category) {
      where.push('p.category_id = ?');
      params.push(q.category);
    }
    if (q.q) {
      // the text is only ever a bound parameter; `%` and `_` typed by a person are matched literally
      where.push(`p.search LIKE ? ESCAPE '\\'`);
      params.push(`%${q.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    const from = `FROM products p JOIN product_branch pb ON pb.product_id = p.id AND pb.branch_id = ? WHERE ${where.join(' AND ')}`;
    const total = (await db.one<{ n: number }>(`SELECT COUNT(*) AS n ${from}`, params))!.n;
    const rows = await db.all<{
      id: number;
      name: string;
      price_minor: number;
      own: number | null;
      currency: 'USD' | 'LBP';
      unit_name: string | null;
      fractional: number;
      image: string | null;
      available_milli: number;
    }>(
      `SELECT p.id, p.name, p.price_minor, pb.price_minor AS own, p.currency, p.unit_name, p.fractional, p.image, pb.available_milli
         ${from} ORDER BY p.name, p.id LIMIT ? OFFSET ?`,
      [...params, q.limit, q.offset],
    );
    const rate = m.rateLbpPerUsd;
    return {
      data: rows.map((r) => {
        const minor = r.own ?? r.price_minor;
        return {
          id: r.id,
          name: r.name,
          price: { minor, currency: r.currency },
          priceLbp: rate ? toLbp({ amount: minor, currency: r.currency }, rate) : null,
          unit: r.unit_name,
          fractional: r.fractional === 1,
          image: r.image,
          availableMilli: r.available_milli,
        };
      }),
      total,
      meta: m,
    };
  });

  // A product picture. Fetched from HQ the first time it is asked for and kept; its name is made from its content, so what HQ sends is checked
  // against the name before it is kept or served.
  const picturesDir = app.picturesDir;
  app.get('/pictures/:name', limited, async (req, reply) => {
    const { name } = parse(z.object({ name: z.string().max(60) }), req.params);
    if (!STORED_NAME.test(name)) throw new AppError(404, 'NOT_FOUND', 'No such picture');
    const ext = name.slice(name.lastIndexOf('.') + 1);
    const file = join(picturesDir, name);
    let bytes: Buffer | null = existsSync(file) ? readFileSync(file) : null;
    if (!bytes) {
      bytes = await app.hq.picture(name);
      if (!bytes || createHash('sha256').update(bytes).digest('hex').slice(0, 24) !== name.slice(0, 24))
        throw new AppError(404, 'NOT_FOUND', 'No such picture');
      mkdirSync(picturesDir, { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, bytes);
      renameSync(temp, file);
    }
    return reply.header('Cache-Control', 'public, max-age=31536000, immutable').type(MIME[ext]!).send(bytes);
  });
}
