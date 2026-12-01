import type { Queryable } from '@pos/core/adapter';
import { newOneTimeCode, newToken, normaliseCode, sha256 } from '@pos/core/credentials';
import { AppError, E } from '@pos/core/errors';
import { computeCart, DEFAULT_LBP_ROUNDING, parseQtyMilli, phoneKey, type CartLine } from '@pos/shared';
import { writeAudit } from '../staff/context';

// The online shop at HQ (docs/22-marketplace.md). The marketplace program calls HQ with its own token (never a person's sign-in) and sees only what
// is published: no costs, no suppliers, no stock figures beyond "how much can be ordered". Orders are written in ONE transaction that also checks
// availability, so two customers cannot take the last item. An order is NOT a sale: it touches no register and no customer balance.

const nowIso = () => new Date().toISOString();

/** A phone number with this many failed deliveries in the last 90 days is asked to call the shop instead of ordering (cash on delivery needs someone to answer the door). */
export const MAX_FAILED_DELIVERIES = 3;
export const FAILED_DELIVERY_DAYS = 90;
/** How many live orders (not yet delivered, failed or cancelled) one customer or one phone may have at a time. Cash on delivery invites abuse; this is the brake. */
export const DEFAULT_MAX_OPEN_ORDERS = 5;
/** The most of one item in one order (100 pieces, or 100 kg): more is a typo or a robot, and a person can phone the shop. */
export const MAX_LINE_QTY_MILLI = 100_000;
export type MarketLimits = { maxOpenOrders: number };
export const LINK_CODE_MINUTES = 30;
/** A branch HQ has not heard from for longer than this takes no new online orders (docs/22 §1). */
export const STALE_BRANCH_MINUTES = 10;
const SEEN_EVERY_SECONDS = 10;
/** An order holds stock back while it is alive and its goods are still on the shelf: until the shop dispatches it (then the stock has really left). */
const RESERVING_STAGES = ['placed', 'accepted', 'ready'] as const;

// ------------------------------------------------------------------ the link

type LinkRow = {
  token_hash: string | null;
  enrol_hash: string | null;
  enrol_expires_at: string | null;
  enrolled_at: string | null;
  last_seen_at: string | null;
};

export type LinkStatus = { connected: boolean; codePending: boolean; enrolledAt: string | null; lastSeenAt: string | null };

export async function linkStatus(q: Queryable): Promise<LinkStatus> {
  const r = (await q.one<LinkRow>('SELECT * FROM market_link WHERE id = 1'))!;
  return {
    connected: r.token_hash !== null,
    codePending: r.enrol_hash !== null && r.enrol_expires_at !== null && r.enrol_expires_at > nowIso(),
    enrolledAt: r.enrolled_at,
    lastSeenAt: r.last_seen_at,
  };
}

/** A one-time code for the marketplace program (shown to an admin once; only its hash is kept). */
export async function issueLinkCode(q: Queryable): Promise<{ code: string; expiresAt: string }> {
  const code = newOneTimeCode();
  const expiresAt = new Date(Date.now() + LINK_CODE_MINUTES * 60_000).toISOString();
  await q.run('UPDATE market_link SET enrol_hash = ?, enrol_expires_at = ? WHERE id = 1', [sha256(normaliseCode(code)), expiresAt]);
  await writeAudit(q, 'market.link-code', 'market-link', 1);
  return { code, expiresAt };
}

/** The marketplace trades the code for its token (shown once). A new enrolment replaces the old token. */
export async function enrolMarket(q: Queryable, code: string): Promise<{ token: string }> {
  const row = await q.one<LinkRow>('SELECT * FROM market_link WHERE id = 1 AND enrol_hash = ?', [sha256(normaliseCode(code))]);
  if (!row || !row.enrol_expires_at || row.enrol_expires_at <= nowIso())
    throw new AppError(422, 'ENROL_CODE_INVALID', 'That code is wrong, already used or has expired. Ask for a new one.');
  const token = newToken();
  await q.run(
    'UPDATE market_link SET token_hash = ?, enrolled_at = ?, last_seen_at = ?, enrol_hash = NULL, enrol_expires_at = NULL WHERE id = 1',
    [sha256(token), nowIso(), nowIso()],
  );
  await writeAudit(q, 'market.enrol', 'market-link', 1);
  return { token };
}

export async function revokeLink(q: Queryable): Promise<void> {
  await q.run('UPDATE market_link SET token_hash = NULL, enrol_hash = NULL, enrol_expires_at = NULL WHERE id = 1');
  await writeAudit(q, 'market.revoke', 'market-link', 1);
}

export async function resolveMarket(q: Queryable, token: string | undefined): Promise<void> {
  const row = token ? await q.one<LinkRow>('SELECT * FROM market_link WHERE id = 1 AND token_hash = ?', [sha256(token)]) : undefined;
  if (!row)
    throw new AppError(401, 'MARKET_UNKNOWN', 'The online shop is not linked to HQ (or its link was removed). Ask HQ for a new code.');
  const seen = row.last_seen_at ? Date.parse(row.last_seen_at) : 0;
  if (Date.now() - seen > SEEN_EVERY_SECONDS * 1000) await q.run('UPDATE market_link SET last_seen_at = ? WHERE id = 1', [nowIso()]);
}

// ------------------------------------------------------------------ zones

export type ZoneRow = {
  id: number;
  name: string;
  branch_id: number;
  fee_lbp: number;
  min_order_lbp: number;
  active: number;
};
export type ZoneInput = { name: string; branchId: number; feeLbp: number; minOrderLbp: number; active?: boolean };

const zoneJson = (z: ZoneRow & { branch_name?: string }) => ({
  id: z.id,
  name: z.name,
  branchId: z.branch_id,
  branchName: z.branch_name ?? null,
  feeLbp: z.fee_lbp,
  minOrderLbp: z.min_order_lbp,
  active: z.active === 1,
});

export async function listZones(q: Queryable) {
  const rows = await q.all<ZoneRow & { branch_name: string }>(
    'SELECT z.*, b.name AS branch_name FROM delivery_zones z JOIN branches b ON b.id = z.branch_id ORDER BY z.name',
  );
  return rows.map(zoneJson);
}

async function mustBeSaleBranch(q: Queryable, branchId: number) {
  const b = await q.one<{ kind: string }>('SELECT kind FROM branches WHERE id = ?', [branchId]);
  if (!b) throw E.unprocessable('BRANCH_UNKNOWN', 'That branch does not exist');
  if (b.kind !== 'sale')
    throw E.unprocessable('NOT_A_SALE_BRANCH', 'A zone is served by a shop. A stock branch (warehouse) has no tills and does not deliver.');
}

async function nameFree(q: Queryable, name: string, exceptId?: number) {
  const taken = await q.one<{ id: number }>('SELECT id FROM delivery_zones WHERE lower(name) = lower(?) AND id <> ?', [
    name,
    exceptId ?? 0,
  ]);
  if (taken) throw E.conflict('ZONE_NAME_TAKEN', `There is already a zone called "${name}"`);
}

export async function createZone(q: Queryable, input: ZoneInput) {
  await mustBeSaleBranch(q, input.branchId);
  await nameFree(q, input.name);
  const now = nowIso();
  const row = (await q.one<{ id: number }>(
    'INSERT INTO delivery_zones (name, branch_id, fee_lbp, min_order_lbp, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
    [input.name, input.branchId, input.feeLbp, input.minOrderLbp, input.active === false ? 0 : 1, now, now],
  ))!;
  await writeAudit(q, 'zone.create', 'delivery-zone', row.id, { name: input.name, branchId: input.branchId });
  return (await listZones(q)).find((z) => z.id === row.id)!;
}

export async function updateZone(q: Queryable, id: number, patch: Partial<ZoneInput>) {
  const z = await q.one<ZoneRow>('SELECT * FROM delivery_zones WHERE id = ?', [id]);
  if (!z) throw E.notFound('Zone');
  if (patch.branchId !== undefined && patch.branchId !== z.branch_id) await mustBeSaleBranch(q, patch.branchId);
  if (patch.name !== undefined) await nameFree(q, patch.name, id);
  await q.run(
    'UPDATE delivery_zones SET name = ?, branch_id = ?, fee_lbp = ?, min_order_lbp = ?, active = ?, updated_at = ? WHERE id = ?',
    [
      patch.name ?? z.name,
      patch.branchId ?? z.branch_id,
      patch.feeLbp ?? z.fee_lbp,
      patch.minOrderLbp ?? z.min_order_lbp,
      patch.active === undefined ? z.active : patch.active ? 1 : 0,
      nowIso(),
      id,
    ],
  );
  await writeAudit(q, 'zone.update', 'delivery-zone', id, patch);
  return (await listZones(q)).find((x) => x.id === id)!;
}

// ------------------------------------------------------------------ what the shop shows

async function currentRate(q: Queryable): Promise<number> {
  const r = await q.one<{ r: number }>(
    'SELECT rate_lbp_per_usd AS r FROM exchange_rates WHERE effective_from <= ? ORDER BY effective_from DESC, id DESC LIMIT 1',
    [nowIso()],
  );
  if (!r) throw new AppError(503, 'NO_RATE', 'HQ has no exchange rate yet, so prices cannot be shown in LBP');
  return r.r;
}

/** Sale branches that can take an order now: switched on, connected, and heard from recently. */
async function openBranchIds(q: Queryable): Promise<Set<number>> {
  const since = new Date(Date.now() - STALE_BRANCH_MINUTES * 60_000).toISOString();
  const rows = await q.all<{ id: number }>(
    `SELECT id FROM branches WHERE kind = 'sale' AND active = 1 AND token_hash IS NOT NULL AND last_seen_at IS NOT NULL AND last_seen_at >= ?`,
    [since],
  );
  return new Set(rows.map((r) => r.id));
}

/** The small part of the feed: the rate, what zones there are and whether each can take orders right now. */
export async function feed(q: Queryable) {
  const [rate, open, zones, categories] = await Promise.all([
    currentRate(q),
    openBranchIds(q),
    listZones(q),
    q.all<{ id: number; name: string }>('SELECT id, name FROM categories ORDER BY name'),
  ]);
  return {
    generatedAt: nowIso(),
    rateLbpPerUsd: rate,
    lbpRounding: DEFAULT_LBP_ROUNDING,
    zones: zones.filter((z) => z.active).map((z) => ({ ...z, open: open.has(z.branchId) })),
    categories,
  };
}

/** On hand minus what open orders hold back, per (branch, product), for products in an id range. Never below zero. */
async function availableFor(q: Queryable, branchIds: number[], from: number, to: number): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (branchIds.length === 0) return out;
  const marks = branchIds.map(() => '?').join(',');
  const held = await q.all<{ branch_id: number; product_id: number; qty: number }>(
    `SELECT branch_id, product_id, SUM(qty_milli_delta) AS qty FROM stock_movements
      WHERE branch_id IN (${marks}) AND product_id BETWEEN ? AND ? GROUP BY branch_id, product_id`,
    [...branchIds, from, to],
  );
  for (const h of held) out.set(`${h.branch_id}:${h.product_id}`, h.qty);
  const reserved = await q.all<{ branch_id: number; product_id: number; qty: number }>(
    `SELECT o.branch_id, i.product_id, SUM(i.qty_milli) AS qty FROM online_order_items i JOIN online_orders o ON o.id = i.order_id
      WHERE o.status = 'placed' AND o.stage IN (${RESERVING_STAGES.map(() => '?').join(',')}) AND o.branch_id IN (${marks}) AND i.product_id BETWEEN ? AND ?
      GROUP BY o.branch_id, i.product_id`,
    [...RESERVING_STAGES, ...branchIds, from, to],
  );
  for (const r of reserved) out.set(`${r.branch_id}:${r.product_id}`, (out.get(`${r.branch_id}:${r.product_id}`) ?? 0) - r.qty);
  for (const [k, v] of out) if (v <= 0) out.delete(k);
  return out;
}

type ProductRow = {
  id: number;
  name: string;
  price_minor: number;
  currency: 'USD' | 'LBP';
  category_id: number | null;
  image_path: string | null;
  unit_name: string | null;
  fractional: number | null;
};

/** A page of published products (active ones), with what each branch can supply. No cost, supplier or alert level ever leaves here. */
export async function productsPage(q: Queryable, after: number, limit: number) {
  const rows = await q.all<ProductRow>(
    `SELECT p.id, p.name, p.price_minor, p.currency, p.category_id, p.image_path, u.name AS unit_name, u.fractional
       FROM products p LEFT JOIN units u ON u.id = p.unit_id
      WHERE p.active = 1 AND p.id > ? ORDER BY p.id LIMIT ?`,
    [after, limit],
  );
  if (rows.length === 0) return { data: [], next: null as number | null };
  const open = [...(await openBranchIds(q))];
  const lo = rows[0]!.id;
  const hi = rows[rows.length - 1]!.id;
  const avail = await availableFor(q, open, lo, hi);
  const overrides = await q.all<{ branch_id: number; product_id: number; price_minor: number }>(
    'SELECT branch_id, product_id, price_minor FROM branch_prices WHERE product_id BETWEEN ? AND ?',
    [lo, hi],
  );
  const own = new Map(overrides.map((o) => [`${o.branch_id}:${o.product_id}`, o.price_minor]));
  const data = rows.map((p) => {
    const branchPrices: Record<string, number> = {};
    const available: Record<string, number> = {};
    for (const b of open) {
      const o = own.get(`${b}:${p.id}`);
      if (o !== undefined && o !== p.price_minor) branchPrices[String(b)] = o;
      const a = avail.get(`${b}:${p.id}`);
      if (a !== undefined) available[String(b)] = a;
    }
    return {
      id: p.id,
      name: p.name,
      price: { minor: p.price_minor, currency: p.currency },
      branchPrices,
      categoryId: p.category_id,
      unit: p.unit_name ? { name: p.unit_name, fractional: p.fractional === 1 } : null,
      image: p.image_path ? p.image_path.replace(/^\/uploads\//, '') : null,
      available,
    };
  });
  return { data, next: rows.length === limit ? hi : null };
}

// ------------------------------------------------------------------ orders

export type OrderLineInput = { productId: number; qty: string };
export type OrderInput = {
  customerId: number;
  customerName: string;
  phone: string;
  zoneId: number;
  address: string;
  note?: string;
  lines: OrderLineInput[];
};

type OrderRow = {
  id: number;
  market_customer_id: number;
  customer_name: string;
  phone: string;
  zone_id: number;
  zone_name: string;
  branch_id: number;
  address: string;
  note: string | null;
  status: string;
  stage: string;
  cancelled_by: string | null;
  final_total_lbp: number | null;
  picked_json: string | null;
  sale_ref: number | null;
  driver_id: number | null;
  run_id: number | null;
  cash_counted_lbp: number | null;
  cash_variance_lbp: number | null;
  rate_lbp_per_usd: number;
  subtotal_lbp: number;
  fee_lbp: number;
  total_lbp: number;
  created_at: string;
  updated_at: string;
};

/** The state a person sees: cancelled, or how far a live order has got. */
export const displayState = (o: { status: string; stage: string }): string => (o.status === 'cancelled' ? 'cancelled' : o.stage);
type ItemRow = { product_id: number; name: string; qty_milli: number; price_minor: number; currency: string; line_total_lbp: number };

async function orderJson(q: Queryable, o: OrderRow, withBranch: boolean) {
  const items = await q.all<ItemRow>(
    'SELECT product_id, name, qty_milli, price_minor, currency, line_total_lbp FROM online_order_items WHERE order_id = ? ORDER BY id',
    [o.id],
  );
  const events = await q.all<{ type: string; at: string }>('SELECT type, at FROM online_order_events WHERE order_id = ? ORDER BY id', [
    o.id,
  ]);
  const driver = o.driver_id
    ? await q.one<{ id: number; name: string }>('SELECT id, name FROM drivers WHERE id = ?', [o.driver_id])
    : undefined;
  const report = await q.one<{ outcome: string; cash_lbp: number; reason: string | null; created_at: string }>(
    'SELECT outcome, cash_lbp, reason, created_at FROM driver_reports WHERE order_id = ?',
    [o.id],
  );
  const picked = o.picked_json ? (JSON.parse(o.picked_json) as { productId: number; qtyMilli: number; lineTotalLbp: number }[]) : null;
  return {
    id: o.id,
    status: displayState(o),
    cancelledBy: o.status === 'cancelled' ? o.cancelled_by : null,
    customer: { id: o.market_customer_id, name: o.customer_name, phone: o.phone },
    zone: { id: o.zone_id, name: o.zone_name },
    ...(withBranch ? { branchId: o.branch_id } : {}),
    address: o.address,
    note: o.note,
    rateLbpPerUsd: o.rate_lbp_per_usd,
    subtotalLbp: o.subtotal_lbp,
    feeLbp: o.fee_lbp,
    totalLbp: o.total_lbp,
    /** What to collect once the shop has packed the order (after any item it did not have). Same as `totalLbp` until then. */
    toPayLbp: o.final_total_lbp ?? o.total_lbp,
    picked,
    saleRef: o.sale_ref,
    runId: o.run_id,
    driver: driver ? { id: driver.id, name: driver.name } : null,
    driverReport: report ? { outcome: report.outcome, cashLbp: report.cash_lbp, reason: report.reason, at: report.created_at } : null,
    cashCountedLbp: o.cash_counted_lbp,
    cashVarianceLbp: o.cash_variance_lbp,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
    lines: items.map((i) => ({
      productId: i.product_id,
      name: i.name,
      qtyMilli: i.qty_milli,
      price: { minor: i.price_minor, currency: i.currency },
      lineTotalLbp: i.line_total_lbp,
    })),
    events,
  };
}

/**
 * Place an order: every figure is worked out here from the catalog (rule 2), the stock is checked and held back in the same transaction, and the
 * same Idempotency-Key gives back the same order. A refused order writes nothing, so its key can be used again after the cause is fixed.
 */
export async function placeOrder(
  q: Queryable,
  key: string,
  input: OrderInput,
  limits: MarketLimits = { maxOpenOrders: DEFAULT_MAX_OPEN_ORDERS },
) {
  const again = await q.one<OrderRow>('SELECT * FROM online_orders WHERE idempotency_key = ?', [key]);
  if (again) {
    if (again.market_customer_id !== input.customerId)
      throw E.conflict('IDEMPOTENCY_KEY_REUSED', 'That Idempotency-Key was used for a different order');
    return { order: await orderJson(q, again, true), replayed: true };
  }

  const zone = await q.one<ZoneRow & { branch_name: string }>(
    'SELECT z.*, b.name AS branch_name FROM delivery_zones z JOIN branches b ON b.id = z.branch_id WHERE z.id = ?',
    [input.zoneId],
  );
  if (!zone || zone.active !== 1) throw E.unprocessable('ZONE_UNKNOWN', 'We do not deliver to that area');
  if (!(await openBranchIds(q)).has(zone.branch_id))
    throw new AppError(
      409,
      'BRANCH_UNAVAILABLE',
      'The shop that serves this area cannot take online orders right now. Please try again in a little while.',
    );

  // Cash on delivery needs someone to answer the door: a phone with too many failed deliveries is asked to call the shop.
  const phone = phoneKey(input.phone);
  if (phone) {
    const since = new Date(Date.now() - FAILED_DELIVERY_DAYS * 86_400_000).toISOString();
    const failed = await q.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM online_orders WHERE phone_key = ? AND stage = 'failed' AND status = 'placed' AND created_at >= ?`,
      [phone, since],
    );
    if ((failed?.n ?? 0) >= MAX_FAILED_DELIVERIES)
      throw new AppError(
        422,
        'TOO_MANY_FAILED_DELIVERIES',
        'We could not deliver your last orders, so please call the shop to place this one.',
      );
  }

  // A customer (or a phone) with too many orders still on their way is asked to wait: the brake on cash-on-delivery abuse.
  const open = await q.one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM online_orders WHERE status = 'placed' AND stage IN ('placed', 'accepted', 'ready', 'out_for_delivery')
       AND (market_customer_id = ? OR (phone_key IS NOT NULL AND phone_key = ?))`,
    [input.customerId, phone ?? ''],
  );
  if ((open?.n ?? 0) >= limits.maxOpenOrders)
    throw new AppError(
      422,
      'TOO_MANY_OPEN_ORDERS',
      'You already have several orders on their way. Please wait for them before placing another, or call the shop.',
    );

  // one line per product (the same product twice is added together)
  const wanted = new Map<number, number>();
  for (const l of input.lines) {
    let milli: number;
    try {
      milli = parseQtyMilli(l.qty);
    } catch {
      throw E.validation(`"${l.qty}" is not a valid quantity`);
    }
    wanted.set(l.productId, (wanted.get(l.productId) ?? 0) + milli);
    if ((wanted.get(l.productId) ?? 0) > MAX_LINE_QTY_MILLI)
      throw new AppError(422, 'QUANTITY_TOO_LARGE', 'That is more of one item than we can deliver in one order. Please call the shop.');
  }
  const ids = [...wanted.keys()];
  const marks = ids.map(() => '?').join(',');
  const products = await q.all<ProductRow>(
    `SELECT p.id, p.name, p.price_minor, p.currency, p.category_id, p.image_path, u.name AS unit_name, u.fractional
       FROM products p LEFT JOIN units u ON u.id = p.unit_id WHERE p.active = 1 AND p.id IN (${marks})`,
    ids,
  );
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const id of ids) {
    const p = byId.get(id);
    if (!p) throw E.unprocessable('PRODUCT_UNAVAILABLE', `Product ${id} is not sold online`);
    if (p.fractional !== 1 && wanted.get(id)! % 1000 !== 0)
      throw E.unprocessable('WHOLE_QUANTITY_ONLY', `"${p.name}" is sold by the piece: use a whole number`);
  }
  const prices = await q.all<{ product_id: number; price_minor: number }>(
    `SELECT product_id, price_minor FROM branch_prices WHERE branch_id = ? AND product_id IN (${marks})`,
    [zone.branch_id, ...ids],
  );
  const own = new Map(prices.map((r) => [r.product_id, r.price_minor]));

  // availability: on hand minus what open orders already hold back at this branch
  const lo = Math.min(...ids);
  const hi = Math.max(...ids);
  const avail = await availableFor(q, [zone.branch_id], lo, hi);
  const short = ids
    .filter((id) => (avail.get(`${zone.branch_id}:${id}`) ?? 0) < wanted.get(id)!)
    .map((id) => ({ productId: id, name: byId.get(id)!.name, availableMilli: avail.get(`${zone.branch_id}:${id}`) ?? 0 }));
  if (short.length > 0)
    throw new AppError(409, 'NOT_ENOUGH_STOCK', 'Some items are no longer available in the quantity you asked for', { short });

  const rate = await currentRate(q);
  const cartLines: CartLine[] = ids.map((id) => {
    const p = byId.get(id)!;
    return {
      unitPrice: { amount: own.get(id) ?? p.price_minor, currency: p.currency },
      qty: (wanted.get(id)! / 1000).toFixed(3).replace(/\.?0+$/, ''),
    };
  });
  const goods = computeCart({ lines: cartLines, rate, lbpRounding: 1 });
  if (goods.subtotalLbp < zone.min_order_lbp)
    throw new AppError(422, 'BELOW_MINIMUM', `The smallest order for ${zone.name} is ${zone.min_order_lbp.toLocaleString('en-US')} LBP`, {
      minOrderLbp: zone.min_order_lbp,
      subtotalLbp: goods.subtotalLbp,
    });
  // the delivery fee is priced like any other line, then the total is rounded as a till does
  const total = computeCart({
    lines: [...cartLines, { unitPrice: { amount: zone.fee_lbp, currency: 'LBP' }, qty: '1' }],
    rate,
    lbpRounding: DEFAULT_LBP_ROUNDING,
  });

  const now = nowIso();
  const created = (await q.one<{ id: number }>(
    `INSERT INTO online_orders (idempotency_key, market_customer_id, customer_name, phone, phone_key, zone_id, zone_name, branch_id, address, note, status,
       rate_lbp_per_usd, rounding_lbp, subtotal_lbp, fee_lbp, total_lbp, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'placed', ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [
      key,
      input.customerId,
      input.customerName,
      input.phone,
      phoneKey(input.phone),
      zone.id,
      zone.name,
      zone.branch_id,
      input.address,
      input.note ?? null,
      rate,
      DEFAULT_LBP_ROUNDING,
      goods.subtotalLbp,
      zone.fee_lbp,
      total.totalLbp,
      now,
      now,
    ],
  ))!;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    const p = byId.get(id)!;
    await q.run(
      'INSERT INTO online_order_items (order_id, product_id, name, qty_milli, price_minor, currency, line_total_lbp) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [created.id, id, p.name, wanted.get(id)!, cartLines[i]!.unitPrice.amount, p.currency, total.lines[i]!.lineTotalLbp],
    );
  }
  await q.run('INSERT INTO online_order_events (order_id, type, actor, at) VALUES (?, ?, ?, ?)', [created.id, 'placed', 'customer', now]);
  // The shop that serves the area gets the order (and only that shop: the change log line carries its id).
  await sendDown(q, zone.branch_id, created.id);
  const row = (await q.one<OrderRow>('SELECT * FROM online_orders WHERE id = ?', [created.id]))!;
  return { order: await orderJson(q, row, true), replayed: false };
}

/** A customer's own orders, newest first. */
export async function ordersOfCustomer(q: Queryable, customerId: number, limit = 50) {
  const rows = await q.all<OrderRow>('SELECT * FROM online_orders WHERE market_customer_id = ? ORDER BY id DESC LIMIT ?', [
    customerId,
    limit,
  ]);
  return Promise.all(rows.map((r) => orderJson(q, r, false)));
}

/** One order of that customer. Someone else's order is simply not found. */
export async function orderOfCustomer(q: Queryable, id: number, customerId: number) {
  const row = await q.one<OrderRow>('SELECT * FROM online_orders WHERE id = ? AND market_customer_id = ?', [id, customerId]);
  if (!row) throw E.notFound('Order');
  return orderJson(q, row, false);
}

/** The customer cancels while the order is still only placed: the stock it held back is free again at once. */
export async function cancelOrderOfCustomer(q: Queryable, id: number, customerId: number) {
  const row = await q.one<OrderRow>('SELECT * FROM online_orders WHERE id = ? AND market_customer_id = ?', [id, customerId]);
  if (!row) throw E.notFound('Order');
  if (row.status !== 'placed' || row.stage !== 'placed')
    throw E.conflict('ORDER_NOT_CANCELLABLE', 'This order can no longer be cancelled here. Please call the shop.');
  const now = nowIso();
  await q.run(
    `UPDATE online_orders SET status = 'cancelled', cancelled_by = 'customer', updated_at = ? WHERE id = ? AND status = 'placed' AND stage = 'placed'`,
    [now, id],
  );
  await q.run('INSERT INTO online_order_events (order_id, type, actor, at) VALUES (?, ?, ?, ?)', [id, 'cancelled', 'customer', now]);
  await sendDown(q, row.branch_id, id, false); // the shop's copy says cancelled
  return orderOfCustomer(q, id, customerId);
}

// ------------------------------------------------------------------ for HQ's staff

export async function listOrdersForStaff(q: Queryable, opts: { status?: string; limit: number }) {
  const rows = opts.status
    ? await q.all<OrderRow & { branch_name: string; driver_name: string | null }>(
        `SELECT o.*, b.name AS branch_name, d.name AS driver_name FROM online_orders o JOIN branches b ON b.id = o.branch_id LEFT JOIN drivers d ON d.id = o.driver_id
          WHERE CASE WHEN o.status = 'cancelled' THEN 'cancelled' ELSE o.stage END = ? ORDER BY o.id DESC LIMIT ?`,
        [opts.status, opts.limit],
      )
    : await q.all<OrderRow & { branch_name: string; driver_name: string | null }>(
        'SELECT o.*, b.name AS branch_name, d.name AS driver_name FROM online_orders o JOIN branches b ON b.id = o.branch_id LEFT JOIN drivers d ON d.id = o.driver_id ORDER BY o.id DESC LIMIT ?',
        [opts.limit],
      );
  return rows.map((o) => ({
    id: o.id,
    status: displayState(o),
    customerName: o.customer_name,
    phone: o.phone,
    zone: o.zone_name,
    branchId: o.branch_id,
    branchName: o.branch_name,
    totalLbp: o.total_lbp,
    toPayLbp: o.final_total_lbp ?? o.total_lbp,
    driverName: o.driver_name ?? null,
    cashVarianceLbp: o.cash_variance_lbp,
    createdAt: o.created_at,
  }));
}

export async function orderForStaff(q: Queryable, id: number) {
  const row = await q.one<OrderRow>('SELECT * FROM online_orders WHERE id = ?', [id]);
  if (!row) throw E.notFound('Order');
  return orderJson(q, row, true);
}

// ------------------------------------------------------------------ handing orders to the shop and taking its progress back (P9b, docs/22 §9)

/** Tell the shop about an order (and, when `withLines`, its lines): a change log line for that branch only, which it pulls like any change from HQ. */
async function sendDown(q: Queryable, branchId: number, orderId: number, withLines = true): Promise<void> {
  const now = nowIso();
  await q.run('INSERT INTO change_log (tbl, pk, op, created_at, branch_id) VALUES (?, ?, ?, ?, ?)', [
    'online_orders',
    orderId,
    'u',
    now,
    branchId,
  ]);
  if (!withLines) return;
  const items = await q.all<{ id: number }>('SELECT id FROM online_order_items WHERE order_id = ? ORDER BY id', [orderId]);
  for (const i of items)
    await q.run('INSERT INTO change_log (tbl, pk, op, created_at, branch_id) VALUES (?, ?, ?, ?, ?)', [
      'online_order_items',
      i.id,
      'u',
      now,
      branchId,
    ]);
}

/**
 * The shop takes an order. This is the one step that asks HQ (the shop calls it, so a customer cancelling and a shop accepting at the same moment are
 * decided in ONE place, one after the other): an order the customer has cancelled cannot be accepted, and an order that is accepted cannot be cancelled by
 * the customer any more. Asking again is fine.
 */
export async function acceptOrder(q: Queryable, branchId: number, orderId: number): Promise<{ stage: string }> {
  const o = await q.one<OrderRow>('SELECT * FROM online_orders WHERE id = ? AND branch_id = ?', [orderId, branchId]);
  if (!o) throw E.notFound('Order');
  if (o.status === 'cancelled') throw E.conflict('ORDER_CANCELLED', 'The customer has cancelled this order');
  if (o.stage === 'placed') {
    const now = nowIso();
    await q.run(`UPDATE online_orders SET stage = 'accepted', updated_at = ? WHERE id = ? AND stage = 'placed' AND status = 'placed'`, [
      now,
      orderId,
    ]);
    await q.run('INSERT INTO online_order_events (order_id, type, actor, at) VALUES (?, ?, ?, ?)', [orderId, 'accepted', 'shop', now]);
    return { stage: 'accepted' };
  }
  return { stage: o.stage };
}

type FulfilmentRow = { id: number; order_id: number; type: string; detail: string | null; created_at: string };
type Detail = {
  lines?: { productId: number; qtyMilli: number; lineTotalLbp: number }[];
  totalLbp?: number;
  saleRef?: number;
  driverId?: number | null;
  runId?: number | null;
  cashCountedLbp?: number;
  varianceLbp?: number;
};

/** The stage an event moves a live order to, and the stages it may come from. */
const MOVES: Record<string, { to: string; from: readonly string[]; event: string }> = {
  accepted: { to: 'accepted', from: ['placed'], event: 'accepted' },
  ready: { to: 'ready', from: ['placed', 'accepted'], event: 'ready' },
  dispatched: { to: 'out_for_delivery', from: ['placed', 'accepted', 'ready'], event: 'out_for_delivery' },
  delivered: { to: 'delivered', from: ['placed', 'accepted', 'ready', 'out_for_delivery'], event: 'delivered' },
  failed: { to: 'failed', from: ['out_for_delivery'], event: 'failed' },
};

/**
 * Take in what a branch did with its online orders (called inside the transaction that stored its facts). Each branch event moves its order along
 * once (a repeated batch is recognised by the event's id and changes nothing), never backwards, and only for an order that belongs to that branch.
 * A rejection by the shop cancels the order and tells the shop's copy.
 */
export async function applyFulfilment(
  q: Queryable,
  branchId: number,
  facts: { tbl: string; op: 'u' | 'd'; row?: Record<string, unknown> }[],
): Promise<void> {
  for (const f of facts) {
    if (f.tbl !== 'order_fulfilment' || f.op !== 'u' || !f.row) continue;
    const e = f.row as unknown as FulfilmentRow;
    const o = await q.one<OrderRow>('SELECT * FROM online_orders WHERE id = ? AND branch_id = ?', [e.order_id, branchId]);
    if (!o) continue; // not an order of this branch: nothing to move
    const now = nowIso();
    const move = MOVES[e.type];
    const rejected = e.type === 'rejected';
    if (!move && !rejected) continue;
    // HQ already recorded the acceptance when the shop asked for it: the branch's own line says nothing new.
    if (e.type === 'accepted' && o.stage !== 'placed') continue;
    const typeName = rejected ? 'cancelled' : move!.event;
    const noted = await q.run(
      `INSERT INTO online_order_events (order_id, type, actor, at, branch_event_id) VALUES (?, ?, 'shop', ?, ?)
         ON CONFLICT (order_id, branch_event_id) WHERE branch_event_id IS NOT NULL DO NOTHING`,
      [o.id, typeName, e.created_at, e.id],
    );
    if (noted.changes === 0) continue; // seen before
    if (rejected) {
      if (o.status === 'placed' && ['placed', 'accepted', 'ready'].includes(o.stage)) {
        await q.run(`UPDATE online_orders SET status = 'cancelled', cancelled_by = 'shop', updated_at = ? WHERE id = ?`, [now, o.id]);
        await sendDown(q, branchId, o.id, false);
      }
      continue;
    }
    if (o.status !== 'placed' || !move!.from.includes(o.stage)) continue; // already further on, or cancelled: never backwards
    let detail: Detail = {};
    try {
      detail = e.detail ? (JSON.parse(e.detail) as Detail) : {};
    } catch {
      detail = {};
    }
    await q.run(`UPDATE online_orders SET stage = ?, updated_at = ? WHERE id = ?`, [move!.to, now, o.id]);
    if (e.type === 'ready' && detail.lines && detail.totalLbp !== undefined && Number.isSafeInteger(detail.totalLbp))
      await q.run('UPDATE online_orders SET final_total_lbp = ?, picked_json = ? WHERE id = ?', [
        detail.totalLbp,
        JSON.stringify(detail.lines),
        o.id,
      ]);
    if (e.type === 'dispatched' && Number.isSafeInteger(detail.runId))
      await q.run('UPDATE online_orders SET run_id = ? WHERE id = ?', [detail.runId ?? null, o.id]);
    if (e.type === 'dispatched' && detail.driverId && Number.isSafeInteger(detail.driverId)) {
      // only a driver of THIS shop can be named by it
      const d = await q.one('SELECT 1 AS x FROM drivers WHERE id = ? AND branch_id = ?', [detail.driverId, branchId]);
      if (d) await q.run('UPDATE online_orders SET driver_id = ? WHERE id = ?', [detail.driverId, o.id]);
    }
    if (e.type === 'delivered' && detail.cashCountedLbp !== undefined && Number.isSafeInteger(detail.cashCountedLbp))
      await q.run('UPDATE online_orders SET cash_counted_lbp = ?, cash_variance_lbp = ? WHERE id = ?', [
        detail.cashCountedLbp,
        Number.isSafeInteger(detail.varianceLbp) ? (detail.varianceLbp ?? 0) : 0,
        o.id,
      ]);
    if (e.type === 'delivered' && detail.saleRef !== undefined && Number.isSafeInteger(detail.saleRef))
      await q.run('UPDATE online_orders SET sale_ref = ? WHERE id = ?', [detail.saleRef, o.id]);
  }
}
