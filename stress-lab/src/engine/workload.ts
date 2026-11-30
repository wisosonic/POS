import { randomUUID } from 'node:crypto';
import { computeCart } from '@pos/shared/pricing';
import type { RunConfig } from '../config';
import type { Rng } from './rng';

// What a till sells: a cart of one to eight products (a few hundred of them most of the sales, as in a real shop), priced and totalled the way the till does, and paid in
// one of six ways. The server recomputes everything (rule 2), so a mistake here would show as a refused sale, never as wrong money.

export type Product = { id: number; priceMinor: number; currency: 'USD' | 'LBP' };
export type Pricing = { rate: number; lbpRounding: number };
export type PayKind = 'cashExact' | 'cashChange' | 'usd' | 'walletSplit' | 'omt' | 'credit';

export type MadeSale = {
  key: string;
  kind: PayKind;
  /** Paid exactly in cash by Walk-In: the kind of sale a return is made from. */
  plain: boolean;
  body: {
    clientSaleId: string;
    customerId?: number;
    items: { productId: number; qty: string; unitPriceLbp: number }[];
    payments: object[];
  };
};

/** Products picked with a long tail: the first ones in the list are far more popular than the last. */
export class ProductPicker {
  private readonly cumulative: number[] = [];
  private readonly total: number;

  constructor(private readonly products: readonly Product[]) {
    let acc = 0;
    for (let i = 0; i < products.length; i++) this.cumulative.push((acc += 1 / Math.pow(i + 8, 0.95)));
    this.total = acc;
  }

  pick(r: Rng): Product {
    const x = r.next() * this.total;
    let lo = 0;
    let hi = this.cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cumulative[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return this.products[lo]!;
  }
}

const CART_SIZES = [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 6, 7, 8];

export function makeSale(
  r: Rng,
  picker: ProductPicker,
  pricing: Pricing,
  mix: RunConfig['traffic']['mix'],
  credit: readonly number[],
  regular: readonly number[],
): MadeSale {
  for (;;) {
    const wanted = r.pick(CART_SIZES);
    const chosen: Product[] = [];
    for (let guard = 0; chosen.length < wanted && guard < 40; guard++) {
      const p = picker.pick(r);
      if (!chosen.includes(p)) chosen.push(p);
    }
    const lines = chosen.map((p) => ({ p, qty: String(r.next() < 0.7 ? 1 : r.int(2, 6)) }));
    const cart = computeCart({
      rate: pricing.rate,
      lbpRounding: pricing.lbpRounding,
      lines: lines.map((l) => ({ unitPrice: { amount: l.p.priceMinor, currency: l.p.currency }, qty: l.qty })),
    });
    const total = cart.totalLbp;
    if (total < 1000) continue;

    let kind = r.weighted<PayKind>([
      ['cashExact', mix.cashExact],
      ['cashChange', mix.cashChange],
      ['usd', mix.usd],
      ['walletSplit', mix.walletSplit],
      ['omt', mix.omt],
      ['credit', mix.credit],
    ]);
    const cash = (amount: number) => ({ method: 'cash', currency: 'LBP', amount });
    const wallet = Math.floor(total / 2 / 1000) * 1000;
    const onAccount = Math.floor((total * 0.4) / 1000) * 1000;
    if (kind === 'walletSplit' && wallet < 1000) kind = 'cashExact';
    if (kind === 'credit' && (onAccount < 1000 || onAccount >= total || credit.length === 0)) kind = 'cashExact';
    let payments: object[];
    let customerId: number | undefined;
    switch (kind) {
      case 'cashChange':
        payments = [cash(total + r.pick([5000, 10_000, 50_000]))];
        break;
      case 'usd':
        payments = [{ method: 'cash', currency: 'USD', amount: Math.ceil((total * 100) / pricing.rate) + 100 }];
        break;
      case 'walletSplit':
        payments = [{ method: 'whish', currency: 'LBP', amount: wallet }, cash(total - wallet)];
        break;
      case 'omt':
        payments = [{ method: 'omt', currency: 'LBP', amount: total }];
        break;
      case 'credit':
        customerId = r.pick(credit);
        payments = [cash(onAccount)];
        break;
      default:
        payments = [cash(total)];
    }
    // One sale in ten names a registered customer even when it is paid in full.
    if (!customerId && regular.length > 0 && r.next() < 0.1) customerId = r.pick(regular);
    return {
      key: randomUUID(),
      kind,
      plain: kind === 'cashExact' && customerId === undefined,
      body: {
        clientSaleId: randomUUID(),
        ...(customerId ? { customerId } : {}),
        items: lines.map((l, i) => ({ productId: l.p.id, qty: l.qty, unitPriceLbp: cart.lines[i]!.unitPriceLbp })),
        payments,
      },
    };
  }
}
