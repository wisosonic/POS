import { parseQtyMilli } from '@pos/shared';
import { z } from 'zod';
import type { Database, Queryable } from '../../db/adapter';
import { AppError, E } from '../../errors';
import { milliToQty } from '../../util/qty';
import { writeAuditQ } from '../audit/service';
import { priceOnlineLines, writeOnlineSale, type OnlineSaleLine } from '../sales/online';
import { hqHeaders } from '../sync/hqClient';
import { getLink } from '../sync/service';
import type { Terminal } from '../terminals/service';

// Online orders at the branch (docs/22 §9, P9b). HQ places an order and sends it here (online_orders, only ever filled from HQ). From then on THIS shop owns
// its progress, and records each step once in order_fulfilment (append-only, sent up to HQ):
//
//   new ──accept──▶ accepted ──pack──▶ ready ──dispatch──▶ out for delivery ──deliver──▶ delivered
//                                  └──reject (before dispatch)                └──fail──▶ failed
//
// Accepting is the only step that asks HQ first, so a customer cancelling and the shop accepting at the same moment are decided in one place. Stock leaves the
// shelf at DISPATCH and comes back if delivery fails (owner's decision, docs/QUESTIONS #10). Delivering is the cash sale (sales/online.ts): the order's locked
// prices, the quantities packed, cash in full, into the open register of the till it is recorded on.

export type State = 'new' | 'accepted' | 'ready' | 'out_for_delivery' | 'delivered' | 'failed' | 'cancelled';

type OrderRow = {
  id: number;
  customer_name: string;
  phone: string;
  zone_name: string;
  address: string;
  note: string | null;
  rate_lbp_per_usd: number;
  rounding_lbp: number;
  subtotal_lbp: number;
  fee_lbp: number;
  total_lbp: number;
  status: string;
  created_at: string;
};
type ItemRow = {
  id: number;
  product_id: number;
  name: string;
  qty_milli: number;
  price_minor: number;
  currency: 'USD' | 'LBP';
  line_total_lbp: number;
};
type EventRow = { id: number; order_id: number; type: string; detail: string | null; user_id: number | null; created_at: string };
type Picked = { lines: { productId: number; qtyMilli: number; lineTotalLbp: number }[]; totalLbp: number };

const STAGE_OF: Record<string, State> = {
  accepted: 'accepted',
  ready: 'ready',
  dispatched: 'out_for_delivery',
  delivered: 'delivered',
  failed: 'failed',
  rejected: 'cancelled',
};
const ORDER = ['accepted', 'ready', 'dispatched', 'delivered', 'failed', 'rejected'];

/** Where an order stands: the furthest step the shop recorded, or cancelled (by the customer, or rejected here). */
export function stateOf(o: Pick<OrderRow, 'status'>, events: Pick<EventRow, 'type'>[]): State {
  const types = new Set(events.map((e) => e.type));
  if (o.status === 'cancelled' || types.has('rejected')) return 'cancelled';
  let state: State = 'new';
  for (const t of ORDER) if (types.has(t) && t !== 'rejected') state = STAGE_OF[t]!;
  return state;
}

const json = (s: string | null): unknown => {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

async function eventsOf(q: Queryable, ids: number[]): Promise<Map<number, EventRow[]>> {
  const out = new Map<number, EventRow[]>();
  if (ids.length === 0) return out;
  const rows = await q.all<EventRow>(
    `SELECT id, order_id, type, detail, user_id, created_at FROM order_fulfilment WHERE order_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
    ids,
  );
  for (const r of rows) out.set(r.order_id, [...(out.get(r.order_id) ?? []), r]);
  return out;
}

export async function listOrders(db: Database, opts: { state?: State | 'open'; limit: number }) {
  const rows = await db.all<OrderRow>('SELECT * FROM online_orders ORDER BY id DESC LIMIT ?', [opts.limit]);
  const events = await eventsOf(
    db,
    rows.map((r) => r.id),
  );
  const counts = await db.all<{ order_id: number; n: number }>(
    `SELECT order_id, COUNT(*) AS n FROM online_order_items WHERE order_id IN (${rows.map(() => '?').join(',') || 'NULL'}) GROUP BY order_id`,
    rows.map((r) => r.id),
  );
  const nItems = new Map(counts.map((c) => [c.order_id, c.n]));
  const list = rows.map((o) => {
    const ev = events.get(o.id) ?? [];
    const state = stateOf(o, ev);
    const ready = json(ev.find((e) => e.type === 'ready')?.detail ?? null) as Picked | null;
    return {
      id: o.id,
      state,
      customerName: o.customer_name,
      phone: o.phone,
      zone: o.zone_name,
      address: o.address,
      itemCount: nItems.get(o.id) ?? 0,
      totalLbp: o.total_lbp,
      toPayLbp: ready?.totalLbp ?? o.total_lbp,
      createdAt: o.created_at,
    };
  });
  const open = new Set<State>(['new', 'accepted', 'ready', 'out_for_delivery']);
  const data =
    opts.state === undefined
      ? list
      : opts.state === 'open'
        ? list.filter((o) => open.has(o.state))
        : list.filter((o) => o.state === opts.state);
  return { data, counts: Object.fromEntries([...open].map((s) => [s, list.filter((o) => o.state === s).length])) };
}

async function loadOrder(q: Queryable, id: number) {
  const o = await q.one<OrderRow>('SELECT * FROM online_orders WHERE id = ?', [id]);
  if (!o) throw E.notFound('Online order');
  const items = await q.all<ItemRow>(
    'SELECT id, product_id, name, qty_milli, price_minor, currency, line_total_lbp FROM online_order_items WHERE order_id = ? ORDER BY id',
    [id],
  );
  const events = (await eventsOf(q, [id])).get(id) ?? [];
  return { o, items, events, state: stateOf(o, events) };
}

export async function getOrder(q: Queryable, id: number) {
  const { o, items, events, state } = await loadOrder(q, id);
  const packed = json(events.find((e) => e.type === 'ready')?.detail ?? null) as Picked | null;
  const delivered = json(events.find((e) => e.type === 'delivered')?.detail ?? null) as {
    saleId?: number;
    saleRef?: number;
    cashCountedLbp?: number;
    varianceLbp?: number;
  } | null;
  const run = await q.one<{ run_id: number; driver_id: number | null }>(
    'SELECT r.id AS run_id, r.driver_id FROM delivery_run_orders x JOIN delivery_runs r ON r.id = x.run_id WHERE x.order_id = ?',
    [id],
  );
  const driver = run?.driver_id
    ? await q.one<{ id: number; name: string }>('SELECT id, name FROM drivers WHERE id = ?', [run.driver_id])
    : undefined;
  const report = await q.one<{ outcome: string; cash_lbp: number; reason: string | null; created_at: string }>(
    'SELECT outcome, cash_lbp, reason, created_at FROM driver_reports WHERE order_id = ?',
    [id],
  );
  const reason = json(events.find((e) => e.type === 'failed' || e.type === 'rejected')?.detail ?? null) as { reason?: string } | null;
  return {
    id: o.id,
    state,
    customerName: o.customer_name,
    phone: o.phone,
    zone: o.zone_name,
    address: o.address,
    note: o.note,
    cancelledByCustomer: o.status === 'cancelled' && !events.some((e) => e.type === 'rejected'),
    subtotalLbp: o.subtotal_lbp,
    feeLbp: o.fee_lbp,
    totalLbp: o.total_lbp,
    toPayLbp: packed?.totalLbp ?? o.total_lbp,
    createdAt: o.created_at,
    lines: items.map((i) => ({
      productId: i.product_id,
      name: i.name,
      qty: milliToQty(i.qty_milli),
      qtyMilli: i.qty_milli,
      price: { minor: i.price_minor, currency: i.currency },
      lineTotalLbp: i.line_total_lbp,
      packedQty: packed ? milliToQty(packed.lines.find((l) => l.productId === i.product_id)?.qtyMilli ?? 0) : null,
    })),
    sale: delivered?.saleId ? { id: delivered.saleId, ref: delivered.saleRef ?? null } : null,
    runId: run?.run_id ?? null,
    driver: driver ? { id: driver.id, name: driver.name } : null,
    /** What the driver said (delivered with this much cash, or failed): the manager settles it. It moves no stock and no money by itself. */
    driverReport: report ? { outcome: report.outcome, cashLbp: report.cash_lbp, reason: report.reason, at: report.created_at } : null,
    cashCountedLbp: delivered?.cashCountedLbp ?? null,
    cashVarianceLbp: delivered?.varianceLbp ?? null,
    reason: reason?.reason ?? null,
    events: events.map((e) => ({ type: e.type, at: e.created_at, userId: e.user_id })),
  };
}

async function note(q: Queryable, userId: number, orderId: number, type: string, detail: unknown): Promise<void> {
  await q.run('INSERT INTO order_fulfilment (order_id, type, detail, user_id, created_at) VALUES (?, ?, ?, ?, ?)', [
    orderId,
    type,
    detail === undefined ? null : JSON.stringify(detail),
    userId,
    new Date().toISOString(),
  ]);
  await writeAuditQ(q, { userId, action: `online-order.${type}`, entity: 'online-order', entityId: orderId });
}

const mustBe = (state: State, ...allowed: State[]) => {
  if (!allowed.includes(state))
    throw new AppError(409, 'ORDER_WRONG_STATE', `This order is ${state.replace(/_/g, ' ')}, so this step is not possible now`, { state });
};

/** Accept: ask HQ first (it settles a race with the customer's own cancel), then write it down. */
export async function acceptOrder(db: Database, userId: number, id: number) {
  const { state } = await loadOrder(db, id);
  if (state === 'accepted') return getOrder(db, id); // asking again is fine
  if (state === 'cancelled') throw new AppError(409, 'ORDER_CANCELLED', 'This order is cancelled');
  mustBe(state, 'new');
  const link = await getLink(db);
  if (!link) throw E.unprocessable('NOT_CONNECTED_TO_HQ', 'Online orders come from HQ: this branch is not connected');
  let res: Response;
  try {
    res = await fetch(`${link.hqUrl}/api/v1/sync/online-orders/${id}/accept`, {
      method: 'POST',
      headers: hqHeaders(link.token, { 'Content-Type': 'application/json' }, link.instanceId),
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(503, 'HQ_UNREACHABLE', 'HQ cannot be reached just now. An order is accepted through HQ: try again in a moment.');
  }
  if (res.status === 409) throw new AppError(409, 'ORDER_CANCELLED', 'The customer has cancelled this order');
  if (!res.ok) throw new AppError(502, 'HQ_REFUSED', `HQ did not accept the order (${res.status})`);
  await db.tx(async (tx) => {
    if (stateOf({ status: 'placed' }, (await eventsOf(tx, [id])).get(id) ?? []) === 'new')
      await note(tx, userId, id, 'accepted', undefined);
  });
  return getOrder(db, id);
}

export const packBody = z.object({
  /** What was really packed, per product: nothing above what was ordered, 0 for "we did not have it". */
  lines: z
    .array(z.object({ productId: z.number().int().positive(), qty: z.string().regex(/^\d+(\.\d{1,3})?$/) }))
    .min(1)
    .max(200),
});

/** Pack: the shop says what it really put in the bag. Never more than was ordered (the price is locked); a missing item is simply left out. */
export async function packOrder(db: Database, userId: number, id: number, body: z.infer<typeof packBody>) {
  await db.tx(async (tx) => {
    const { o, items, state } = await loadOrder(tx, id);
    mustBe(state, 'accepted');
    const asked = new Map(items.map((i) => [i.product_id, i]));
    const packed = new Map<number, number>();
    for (const l of body.lines) {
      const item = asked.get(l.productId);
      if (!item) throw E.unprocessable('NOT_IN_ORDER', `Product ${l.productId} is not in this order`);
      const milli = l.qty === '0' ? 0 : parseQtyMilli(l.qty);
      if (milli > item.qty_milli)
        throw E.unprocessable('MORE_THAN_ORDERED', `"${item.name}": at most ${milliToQty(item.qty_milli)} was ordered`);
      const piece = await tx.one<{ fractional: number | null; unit: string | null }>(
        'SELECT u.fractional AS fractional, u.name AS unit FROM products p LEFT JOIN units u ON u.id = p.unit_id WHERE p.id = ?',
        [l.productId],
      );
      if (milli > 0 && piece?.unit && piece.fractional === 0 && milli % 1000 !== 0)
        throw E.unprocessable('WHOLE_QUANTITY_ONLY', `"${item.name}" is sold by the piece: use a whole number`);
      packed.set(l.productId, milli);
    }
    const lines: OnlineSaleLine[] = items
      .map((i) => ({ productId: i.product_id, qtyMilli: packed.get(i.product_id) ?? 0, priceMinor: i.price_minor, currency: i.currency }))
      .filter((l) => l.qtyMilli > 0);
    if (lines.length === 0)
      throw E.unprocessable('NOTHING_PACKED', 'Nothing is packed. If none of it can be supplied, reject the order instead.');
    const price = priceOnlineLines({ rateLbpPerUsd: o.rate_lbp_per_usd, roundingLbp: o.rounding_lbp, feeLbp: o.fee_lbp, lines });
    const detail: Picked = {
      lines: lines.map((l, i) => ({ productId: l.productId, qtyMilli: l.qtyMilli, lineTotalLbp: price.priced.lines[i]!.lineTotalLbp })),
      totalLbp: price.totalLbp,
    };
    await note(tx, userId, id, 'ready', detail);
  });
  return getOrder(db, id);
}

async function packedOf(q: Queryable, id: number): Promise<{ productId: number; qtyMilli: number; lineTotalLbp: number }[]> {
  const { events } = await loadOrder(q, id);
  const ready = json(events.find((e) => e.type === 'ready')?.detail ?? null) as Picked | null;
  if (!ready) throw new AppError(409, 'ORDER_WRONG_STATE', 'This order has not been packed');
  return ready.lines;
}

/** Who may be named on a run: a driver HQ gave this shop and has not switched off. */
async function activeDriver(q: Queryable, driverId: number | null | undefined) {
  if (driverId === null || driverId === undefined) return null;
  const d = await q.one<{ id: number; name: string; active: number }>('SELECT id, name, active FROM drivers WHERE id = ?', [driverId]);
  if (!d || d.active !== 1)
    throw E.unprocessable('DRIVER_UNKNOWN', "That driver is not one of this shop's drivers (or has been switched off)");
  return d;
}

export const dispatchBody = z.object({ driverId: z.number().int().positive().nullable().optional() });
export const runBody = z.object({
  orderIds: z.array(z.number().int().positive()).min(1).max(30),
  driverId: z.number().int().positive().nullable().optional(),
});

/**
 * Send orders out: ONE run (a driver, or nobody named) for the orders sent together. The goods leave the shelf now (stock goes out at dispatch), each order
 * records its own step, and the run remembers which driver took which orders. Every order must be packed and ready; if one is not, none leaves.
 */
export async function dispatchMany(db: Database, userId: number, ids: number[], driverId?: number | null) {
  const unique = [...new Set(ids)];
  const runId = await db.tx(async (tx) => {
    const driver = await activeDriver(tx, driverId);
    const warehouse = await tx.one<{ id: number }>('SELECT id FROM warehouses ORDER BY id LIMIT 1');
    if (!warehouse) throw E.unprocessable('NO_WAREHOUSE', 'This branch has no warehouse');
    for (const id of unique) mustBe((await loadOrder(tx, id)).state, 'ready');
    const run = (await tx.one<{ id: number }>(
      'INSERT INTO delivery_runs (driver_id, created_by, created_at) VALUES (?, ?, ?) RETURNING id',
      [driver?.id ?? null, userId, new Date().toISOString()],
    ))!;
    for (const id of unique) {
      const lines = await packedOf(tx, id);
      for (const l of lines) {
        await tx.run(
          `INSERT INTO stock_movements (product_id, warehouse_id, qty_milli_delta, reason, ref_type, ref_id, user_id, note) VALUES (?, ?, ?, 'adjustment', 'online_order', ?, ?, ?)`,
          [l.productId, warehouse.id, -l.qtyMilli, id, userId, `Online order #${id}: dispatched`],
        );
        await tx.run(
          `INSERT INTO stock_levels (product_id, warehouse_id, qty_milli) VALUES (?, ?, ?)
           ON CONFLICT (product_id, warehouse_id) DO UPDATE SET qty_milli = stock_levels.qty_milli + excluded.qty_milli`,
          [l.productId, warehouse.id, -l.qtyMilli],
        );
      }
      await tx.run('INSERT INTO delivery_run_orders (order_id, run_id) VALUES (?, ?)', [id, run.id]);
      await note(tx, userId, id, 'dispatched', { driverId: driver?.id ?? null, runId: run.id });
    }
    return run.id;
  });
  return { runId, orders: await Promise.all(unique.map((id) => getOrder(db, id))) };
}

/** Dispatch one order (a run of one). */
export async function dispatchOrder(db: Database, userId: number, id: number, driverId?: number | null) {
  await dispatchMany(db, userId, [id], driverId);
  return getOrder(db, id);
}

/** Delivered: the driver hands over the cash and it becomes a sale in the open register of this till. */
export const deliverBody = z.object({ cashCountedLbp: z.number().int().min(0).max(1_000_000_000).optional() });

export async function deliverOrder(db: Database, userId: number, terminal: Terminal, id: number, cashCountedLbp?: number) {
  await db.tx(async (tx) => {
    const { o, items, state } = await loadOrder(tx, id);
    mustBe(state, 'out_for_delivery');
    const packed = await packedOf(tx, id);
    const byProduct = new Map(items.map((i) => [i.product_id, i]));
    const lines: OnlineSaleLine[] = packed.map((l) => {
      const item = byProduct.get(l.productId)!;
      return { productId: l.productId, qtyMilli: l.qtyMilli, priceMinor: item.price_minor, currency: item.currency };
    });
    const sale = await writeOnlineSale(tx, { id: userId }, terminal, {
      orderId: id,
      rateLbpPerUsd: o.rate_lbp_per_usd,
      roundingLbp: o.rounding_lbp,
      feeLbp: o.fee_lbp,
      lines,
    });
    // What the manager counted when the driver handed the cash over, against what was due: a difference is written down (never hidden), and the till's
    // own count at closing will show it too.
    const counted = cashCountedLbp ?? sale.totalLbp;
    await note(tx, userId, id, 'delivered', {
      saleId: sale.saleId,
      saleRef: sale.ref,
      totalLbp: sale.totalLbp,
      cashCountedLbp: counted,
      varianceLbp: counted - sale.totalLbp,
    });
  });
  return getOrder(db, id);
}

export const reasonBody = z.object({ reason: z.string().trim().min(3).max(300) });

/** The delivery failed (nobody home, refused): the goods come back to the shelf. */
export async function failOrder(db: Database, userId: number, id: number, reason: string) {
  await db.tx(async (tx) => {
    const { state } = await loadOrder(tx, id);
    mustBe(state, 'out_for_delivery');
    const lines = await packedOf(tx, id);
    const warehouse = await tx.one<{ id: number }>('SELECT id FROM warehouses ORDER BY id LIMIT 1');
    for (const l of lines) {
      await tx.run(
        `INSERT INTO stock_movements (product_id, warehouse_id, qty_milli_delta, reason, ref_type, ref_id, user_id, note) VALUES (?, ?, ?, 'adjustment', 'online_order', ?, ?, ?)`,
        [l.productId, warehouse!.id, l.qtyMilli, id, userId, `Online order #${id}: delivery failed, back on the shelf`],
      );
      await tx.run(
        `INSERT INTO stock_levels (product_id, warehouse_id, qty_milli) VALUES (?, ?, ?)
         ON CONFLICT (product_id, warehouse_id) DO UPDATE SET qty_milli = stock_levels.qty_milli + excluded.qty_milli`,
        [l.productId, warehouse!.id, l.qtyMilli],
      );
    }
    await note(tx, userId, id, 'failed', { reason });
  });
  return getOrder(db, id);
}

/** The shop cannot or will not serve the order (before it leaves): it is cancelled, with the reason. Nothing had left the shelf. */
export async function rejectOrder(db: Database, userId: number, id: number, reason: string) {
  await db.tx(async (tx) => {
    const { state } = await loadOrder(tx, id);
    mustBe(state, 'new', 'accepted', 'ready');
    await note(tx, userId, id, 'rejected', { reason });
  });
  return getOrder(db, id);
}

/** This shop's drivers (HQ's list, down to here). */
export async function listDrivers(q: Queryable) {
  const rows = await q.all<{ id: number; name: string; active: number }>('SELECT id, name, active FROM drivers ORDER BY name');
  const out = await q.all<{ driver_id: number; n: number }>(
    `SELECT r.driver_id, COUNT(*) AS n FROM delivery_run_orders x JOIN delivery_runs r ON r.id = x.run_id
      WHERE r.driver_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM order_fulfilment f WHERE f.order_id = x.order_id AND f.type IN ('delivered', 'failed'))
      GROUP BY r.driver_id`,
  );
  const busy = new Map(out.map((o) => [o.driver_id, o.n]));
  return rows.map((d) => ({ id: d.id, name: d.name, active: d.active === 1, ordersOut: busy.get(d.id) ?? 0 }));
}

/** The latest runs: who took what, what is still out, what was due, what was counted. A run with every order settled is closed. */
export async function listRuns(db: Database, limit = 30) {
  const runs = await db.all<{ id: number; driver_id: number | null; created_at: string }>(
    'SELECT id, driver_id, created_at FROM delivery_runs ORDER BY id DESC LIMIT ?',
    [limit],
  );
  const out = [];
  for (const run of runs) {
    const driver = run.driver_id ? await db.one<{ name: string }>('SELECT name FROM drivers WHERE id = ?', [run.driver_id]) : undefined;
    const ids = (
      await db.all<{ order_id: number }>('SELECT order_id FROM delivery_run_orders WHERE run_id = ? ORDER BY order_id', [run.id])
    ).map((x) => x.order_id);
    const orders = await Promise.all(ids.map((id) => getOrder(db, id)));
    const settled = orders.filter((o) => o.state === 'delivered' || o.state === 'failed');
    const counted = orders.reduce((n, o) => n + (o.cashCountedLbp ?? 0), 0);
    const due = orders.filter((o) => o.state === 'delivered').reduce((n, o) => n + o.toPayLbp, 0);
    out.push({
      id: run.id,
      driver: driver?.name ?? null,
      createdAt: run.created_at,
      closed: settled.length === orders.length,
      orders: orders.map((o) => ({
        id: o.id,
        state: o.state,
        customerName: o.customerName,
        toPayLbp: o.toPayLbp,
        driverReport: o.driverReport,
        cashCountedLbp: o.cashCountedLbp,
        cashVarianceLbp: o.cashVarianceLbp,
      })),
      dueLbp: due,
      countedLbp: counted,
      varianceLbp: counted - due,
    });
  }
  return { data: out };
}
