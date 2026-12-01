import { computeCart, lineTotal, toReceiptName, usdToLbp, type CartLine } from '@pos/shared';
import type { Queryable } from '../../db/adapter';
import { nextRefQ } from '../../db/counters';
import { E } from '../../errors';
import { milliToQty } from '../../util/qty';
import { writeAuditQ } from '../audit/service';
import { bumpExpected, requireOpenSession } from '../registers/service';
import { walkInCustomerIdQ } from '../settings/context';
import { warehouseOf, type Terminal } from '../terminals/service';

// The cash sale an online order becomes when it is delivered (docs/22 §9). It is written HERE, next to createSale, and only from the delivery step of an
// online order, inside that step's one transaction (CLAUDE.md rule 3: the sale, its lines, the payment, the stock and the register commit together or not
// at all). The prices are the ones the customer was quoted when they ordered (locked, at the rate they saw), for the quantities the shop actually packed;
// the delivery fee is a line with no product and no stock. The customer pays in cash, in full, never on account (rule 15 is untouched).
//
// Stock: it already left the shelf when the order was dispatched. The sale's own stock movement would take it out a second time, so a movement of the same
// size puts it back in this same step: the ledger shows the goods out once (at dispatch) and the sale on its own receipt.

export type OnlineSaleLine = { productId: number; qtyMilli: number; priceMinor: number; currency: 'USD' | 'LBP' };
export type OnlineSaleInput = {
  orderId: number;
  rateLbpPerUsd: number;
  roundingLbp: number;
  feeLbp: number;
  lines: OnlineSaleLine[];
};

type ProductRow = {
  id: number;
  name: string;
  receipt_name: string | null;
  barcode: string;
  cost_minor: number;
  currency: 'USD' | 'LBP';
  brand_name: string | null;
  unit_name: string | null;
};

/** What the customer pays for these lines at the quoted prices: the same working HQ does when it takes the order (docs/22 §3). */
export function priceOnlineLines(input: Pick<OnlineSaleInput, 'rateLbpPerUsd' | 'roundingLbp' | 'feeLbp' | 'lines'>) {
  const cartLines: CartLine[] = input.lines.map((l) => ({
    unitPrice: { amount: l.priceMinor, currency: l.currency },
    qty: milliToQty(l.qtyMilli),
  }));
  const goods = computeCart({ lines: cartLines, rate: input.rateLbpPerUsd, lbpRounding: 1 });
  const total = computeCart({
    lines: [...cartLines, { unitPrice: { amount: input.feeLbp, currency: 'LBP' }, qty: '1' }],
    rate: input.rateLbpPerUsd,
    lbpRounding: input.roundingLbp,
  });
  return { goodsLbp: goods.subtotalLbp, totalLbp: total.totalLbp, priced: total };
}

export async function writeOnlineSale(
  q: Queryable,
  actor: { id: number },
  terminal: Terminal,
  input: OnlineSaleInput,
): Promise<{ saleId: number; ref: number; totalLbp: number }> {
  if (input.lines.length === 0) throw E.unprocessable('NOTHING_PACKED', 'Nothing was packed for this order');
  const session = await requireOpenSession(q, terminal);
  const warehouseId = await warehouseOf(q, terminal);
  const customerId = await walkInCustomerIdQ(q);
  const { totalLbp, priced } = priceOnlineLines(input);

  const products = new Map<number, ProductRow>();
  for (const l of input.lines) {
    const p = await q.one<ProductRow>(
      `SELECT p.id, p.name, p.receipt_name, p.barcode, p.cost_minor, p.currency, b.name AS brand_name, u.name AS unit_name
         FROM products p LEFT JOIN brands b ON b.id = p.brand_id LEFT JOIN units u ON u.id = p.unit_id WHERE p.id = ?`,
      [l.productId],
    );
    if (!p) throw E.unprocessable('INVALID_REFERENCE', `Product ${l.productId} is not in this shop's catalog`);
    products.set(p.id, p);
  }
  const unitCostLbp = (p: ProductRow, rate: number) => (p.currency === 'LBP' ? p.cost_minor : usdToLbp(p.cost_minor, rate));
  const costLbp = input.lines.reduce((sum, l) => {
    const p = products.get(l.productId)!;
    return sum + lineTotal(unitCostLbp(p, input.rateLbpPerUsd), milliToQty(l.qtyMilli));
  }, 0);

  const ref = await nextRefQ(q, 'sale_ref');
  const sale = (await q.one<{ id: number }>(
    `INSERT INTO sales (ref, session_id, user_id, customer_id, warehouse_id, rate_lbp_per_usd, subtotal_lbp, discount_lbp, rounding_lbp,
                        total_lbp, paid_lbp, change_lbp, rest_lbp, profit_lbp, status, notes, client_sale_id, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, 0, ?, 'paid', ?, NULL, ?) RETURNING id`,
    [
      ref,
      session.id,
      actor.id,
      customerId,
      warehouseId,
      input.rateLbpPerUsd,
      priced.subtotalLbp,
      priced.roundingLbp,
      totalLbp,
      totalLbp,
      totalLbp - costLbp,
      `Online order #${input.orderId}`,
      `online-order-${input.orderId}`,
    ],
  ))!;
  const saleId = sale.id;

  for (const [i, l] of input.lines.entries()) {
    const p = products.get(l.productId)!;
    const line = priced.lines[i]!;
    await q.run(
      `INSERT INTO sale_items (sale_id, product_id, name_snap, receipt_name_snap, barcode_snap, brand_snap, unit_snap, qty_milli, unit_price_lbp, unit_cost_lbp, line_total_lbp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        saleId,
        p.id,
        p.name,
        toReceiptName({ name: p.name, receiptName: p.receipt_name }),
        p.barcode,
        p.brand_name ?? '',
        p.unit_name ?? '',
        l.qtyMilli,
        line.unitPriceLbp,
        unitCostLbp(p, input.rateLbpPerUsd),
        line.lineTotalLbp,
      ],
    );
    // The sale takes the goods out as every sale does (rule 5: the ledger), and the same amount goes back in: they left at dispatch.
    await q.run(
      `INSERT INTO stock_movements (product_id, warehouse_id, qty_milli_delta, reason, ref_type, ref_id, user_id) VALUES (?, ?, ?, 'sale', 'sale', ?, ?)`,
      [p.id, warehouseId, -l.qtyMilli, saleId, actor.id],
    );
    await q.run(
      `INSERT INTO stock_movements (product_id, warehouse_id, qty_milli_delta, reason, ref_type, ref_id, user_id, note) VALUES (?, ?, ?, 'adjustment', 'online_order', ?, ?, ?)`,
      [p.id, warehouseId, l.qtyMilli, input.orderId, actor.id, `Online order #${input.orderId}: left the shelf when it was dispatched`],
    );
  }
  // The delivery fee: a line with no product and no stock.
  const feeLine = priced.lines[input.lines.length]!;
  await q.run(
    `INSERT INTO sale_items (sale_id, product_id, name_snap, receipt_name_snap, barcode_snap, brand_snap, unit_snap, qty_milli, unit_price_lbp, unit_cost_lbp, line_total_lbp)
     VALUES (?, NULL, 'Delivery fee', 'Delivery fee', '', '', '', 1000, ?, 0, ?)`,
    [saleId, feeLine.unitPriceLbp, feeLine.lineTotalLbp],
  );

  await q.run('INSERT INTO payments (sale_id, method, currency, amount, rate_snap) VALUES (?, ?, ?, ?, ?)', [
    saleId,
    'cash',
    'LBP',
    totalLbp,
    input.rateLbpPerUsd,
  ]);
  await bumpExpected(q, session.id, { method: 'cash', currency: 'LBP' }, totalLbp, {
    kind: 'sale',
    refType: 'sale',
    refId: saleId,
    userId: actor.id,
  });
  await writeAuditQ(q, {
    userId: actor.id,
    action: 'sale.online',
    entity: 'sale',
    entityId: saleId,
    after: { orderId: input.orderId, totalLbp },
  });
  return { saleId, ref, totalLbp };
}
