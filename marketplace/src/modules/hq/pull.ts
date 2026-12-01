import type { Database } from '@pos/core/adapter';
import type { HqClient } from './client';

// The read copy of HQ's catalog (docs/22 §2). A crowd browsing the shop never touches HQ: the shop pulls the published catalog every minute and
// answers from its own copy. The whole copy is replaced in ONE transaction after everything has been fetched, so a customer never sees half of it,
// and when HQ cannot be reached the last copy stays (with its age, so the storefront can say it may be out of date).

/** A copy older than this is shown as "may be out of date". */
export const STALE_MINUTES = 10;

type Feed = {
  rateLbpPerUsd: number;
  lbpRounding: number;
  zones: { id: number; name: string; branchId: number; feeLbp: number; minOrderLbp: number; open: boolean }[];
  categories: { id: number; name: string }[];
};
type PageProduct = {
  id: number;
  name: string;
  price: { minor: number; currency: string };
  branchPrices: Record<string, number>;
  categoryId: number | null;
  unit: { name: string; fractional: boolean } | null;
  image: string | null;
  available: Record<string, number>;
};
type Page = { data: PageProduct[]; next: number | null };

export type PullResult = { ok: true; products: number } | { ok: false; error: string };

export async function pullCatalog(db: Database, hq: HqClient): Promise<PullResult> {
  const now = () => new Date().toISOString();
  const fail = async (error: string): Promise<PullResult> => {
    await db.run('UPDATE catalog_meta SET attempted_at = ?, last_error = ? WHERE id = 1', [now(), error]);
    return { ok: false, error };
  };
  if (!(await hq.isLinked())) return fail('not linked to HQ yet');
  let feed: Feed;
  const products: PageProduct[] = [];
  try {
    const f = await hq.call<Feed>('GET', '/market/feed');
    if (f.status !== 200) return fail(`HQ answered ${f.status} to the feed`);
    feed = f.body;
    let after = 0;
    for (let guard = 0; guard < 1000; guard++) {
      const p = await hq.call<Page>('GET', `/market/products?after=${after}&limit=500`, { timeoutMs: 30_000 });
      if (p.status !== 200) return fail(`HQ answered ${p.status} to the products`);
      products.push(...p.body.data);
      if (p.body.next === null) break;
      after = p.body.next;
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'HQ could not be reached');
  }

  await db.tx(async (tx) => {
    for (const t of ['product_branch', 'products', 'categories', 'zones']) await tx.run(`DELETE FROM ${t}`);
    for (const z of feed.zones)
      await tx.run('INSERT INTO zones (id, name, branch_id, fee_lbp, min_order_lbp, open) VALUES (?, ?, ?, ?, ?, ?)', [
        z.id,
        z.name,
        z.branchId,
        z.feeLbp,
        z.minOrderLbp,
        z.open ? 1 : 0,
      ]);
    for (const c of feed.categories) await tx.run('INSERT INTO categories (id, name) VALUES (?, ?)', [c.id, c.name]);
    for (const p of products) {
      await tx.run(
        'INSERT INTO products (id, name, price_minor, currency, category_id, unit_name, fractional, image, search) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          p.id,
          p.name,
          p.price.minor,
          p.price.currency,
          p.categoryId,
          p.unit?.name ?? null,
          p.unit?.fractional ? 1 : 0,
          p.image,
          p.name.toLowerCase(),
        ],
      );
      const branches = new Set([...Object.keys(p.available), ...Object.keys(p.branchPrices)]);
      for (const b of branches)
        await tx.run('INSERT INTO product_branch (product_id, branch_id, available_milli, price_minor) VALUES (?, ?, ?, ?)', [
          p.id,
          Number(b),
          p.available[b] ?? 0,
          p.branchPrices[b] ?? null,
        ]);
    }
    await tx.run(
      'UPDATE catalog_meta SET rate_lbp_per_usd = ?, lbp_rounding = ?, pulled_at = ?, attempted_at = ?, last_error = NULL WHERE id = 1',
      [feed.rateLbpPerUsd, feed.lbpRounding, now(), now()],
    );
  });
  return { ok: true, products: products.length };
}

/** Pulls on a timer. It never throws out of its loop and never holds the server open on shutdown. */
export class CatalogPuller {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly db: Database,
    private readonly hq: HqClient,
    private readonly everySeconds: number,
    private readonly log: { warn: (o: object, m: string) => void },
  ) {}

  /** Pull once now (a failure is logged, never thrown). */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const r = await pullCatalog(this.db, this.hq);
      if (!r.ok) this.log.warn({ error: r.error }, 'catalog pull failed; keeping the last copy');
    } catch (e) {
      this.log.warn({ error: e instanceof Error ? e.message : 'unknown' }, 'catalog pull crashed; keeping the last copy');
    } finally {
      this.running = false;
    }
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.everySeconds * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
