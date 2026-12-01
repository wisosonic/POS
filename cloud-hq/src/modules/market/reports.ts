import type { Queryable } from '@pos/core/adapter';

// Online shop reports (docs/22 §11, P9d): what the online shop did in a period, by shop, by area and by driver. Plain aggregates over HQ's orders; nothing here
// carries a customer's name, phone or address. A period is the days the orders were PLACED (UTC dates, from inclusive to inclusive).

type OrderRow = {
  id: number;
  branch_id: number;
  zone_name: string;
  status: string;
  stage: string;
  cancelled_by: string | null;
  total_lbp: number;
  final_total_lbp: number | null;
  picked_json: string | null;
  driver_id: number | null;
  cash_variance_lbp: number | null;
  cash_counted_lbp: number | null;
};

const startOf = (day: string) => `${day}T00:00:00.000Z`;
const endOf = (day: string) => new Date(Date.parse(startOf(day)) + 86_400_000).toISOString();

type Bucket = { placed: number; delivered: number; failed: number; cancelled: number; open: number; salesLbp: number };
const empty = (): Bucket => ({ placed: 0, delivered: 0, failed: 0, cancelled: 0, open: 0, salesLbp: 0 });
function add(b: Bucket, o: OrderRow): void {
  b.placed++;
  if (o.status === 'cancelled') b.cancelled++;
  else if (o.stage === 'delivered') {
    b.delivered++;
    b.salesLbp += o.final_total_lbp ?? o.total_lbp;
  } else if (o.stage === 'failed') b.failed++;
  else b.open++;
}

export async function onlineReport(q: Queryable, from: string, to: string) {
  const orders = await q.all<OrderRow>(
    `SELECT id, branch_id, zone_name, status, stage, cancelled_by, total_lbp, final_total_lbp, picked_json, driver_id, cash_variance_lbp, cash_counted_lbp
       FROM online_orders WHERE created_at >= ? AND created_at < ? ORDER BY id`,
    [startOf(from), endOf(to)],
  );
  const branches = new Map((await q.all<{ id: number; name: string }>('SELECT id, name FROM branches')).map((b) => [b.id, b.name]));
  const drivers = new Map((await q.all<{ id: number; name: string }>('SELECT id, name FROM drivers')).map((d) => [d.id, d.name]));

  const totals = empty();
  const byBranch = new Map<number, Bucket>();
  const byZone = new Map<string, Bucket>();
  const byDriver = new Map<number, { delivered: number; failed: number; cashCountedLbp: number; cashVarianceLbp: number }>();
  let cancelledByCustomer = 0;
  let cancelledByShop = 0;
  let orderedMilli = 0;
  let packedMilli = 0;
  for (const o of orders) {
    add(totals, o);
    add(byBranch.get(o.branch_id) ?? byBranch.set(o.branch_id, empty()).get(o.branch_id)!, o);
    add(byZone.get(o.zone_name) ?? byZone.set(o.zone_name, empty()).get(o.zone_name)!, o);
    if (o.status === 'cancelled') {
      if (o.cancelled_by === 'shop') cancelledByShop++;
      else cancelledByCustomer++;
    }
    if (o.driver_id && (o.stage === 'delivered' || o.stage === 'failed') && o.status === 'placed') {
      const d =
        byDriver.get(o.driver_id) ??
        byDriver.set(o.driver_id, { delivered: 0, failed: 0, cashCountedLbp: 0, cashVarianceLbp: 0 }).get(o.driver_id)!;
      if (o.stage === 'delivered') d.delivered++;
      else d.failed++;
      d.cashCountedLbp += o.cash_counted_lbp ?? 0;
      d.cashVarianceLbp += o.cash_variance_lbp ?? 0;
    }
  }

  // How much of what customers ordered really went out the door (a shop that often has nothing is a shop to look at), over delivered orders.
  const deliveredIds = orders.filter((o) => o.stage === 'delivered' && o.status === 'placed').map((o) => o.id);
  if (deliveredIds.length > 0) {
    const marks = deliveredIds.map(() => '?').join(',');
    const items = await q.all<{ order_id: number; product_id: number; qty_milli: number }>(
      `SELECT order_id, product_id, qty_milli FROM online_order_items WHERE order_id IN (${marks})`,
      deliveredIds,
    );
    const picked = new Map(
      orders
        .filter((o) => o.picked_json)
        .map((o) => [
          o.id,
          new Map((JSON.parse(o.picked_json!) as { productId: number; qtyMilli: number }[]).map((p) => [p.productId, p.qtyMilli])),
        ]),
    );
    for (const i of items) {
      orderedMilli += i.qty_milli;
      packedMilli += picked.get(i.order_id)?.get(i.product_id) ?? i.qty_milli;
    }
  }

  // Order-to-delivery time: from the order being placed to the shop recording the delivery (the minutes between the two events).
  let minutes = 0;
  let timed = 0;
  if (deliveredIds.length > 0) {
    const marks = deliveredIds.map(() => '?').join(',');
    const times = await q.all<{ order_id: number; type: string; at: string }>(
      `SELECT order_id, type, at FROM online_order_events WHERE order_id IN (${marks}) AND type IN ('placed', 'delivered')`,
      deliveredIds,
    );
    const by = new Map<number, { placed?: number; delivered?: number }>();
    for (const t of times) by.set(t.order_id, { ...by.get(t.order_id), [t.type]: Date.parse(t.at) });
    for (const t of by.values())
      if (t.placed !== undefined && t.delivered !== undefined && t.delivered >= t.placed) {
        minutes += (t.delivered - t.placed) / 60_000;
        timed++;
      }
  }

  const rows = <K>(m: Map<K, Bucket>, name: (k: K) => string) =>
    [...m].map(([k, b]) => ({ name: name(k), ...b })).sort((a, b) => b.placed - a.placed);
  return {
    from,
    to,
    totals: {
      ...totals,
      cancelledByCustomer,
      cancelledByShop,
      averageOrderLbp: totals.delivered > 0 ? Math.round(totals.salesLbp / totals.delivered) : 0,
      averageMinutesToDeliver: timed > 0 ? Math.round(minutes / timed) : null,
      fillPercent: orderedMilli > 0 ? Math.round((packedMilli * 100) / orderedMilli) : null,
      cashVarianceLbp: [...byDriver.values()].reduce((n, d) => n + d.cashVarianceLbp, 0),
    },
    byBranch: rows(byBranch, (id) => branches.get(id) ?? `#${id}`),
    byZone: rows(byZone, (name) => name),
    byDriver: [...byDriver].map(([id, d]) => ({ name: drivers.get(id) ?? `#${id}`, ...d })).sort((a, b) => b.delivered - a.delivered),
  };
}
