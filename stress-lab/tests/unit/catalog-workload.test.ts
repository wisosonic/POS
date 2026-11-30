import { computeCart } from '@pos/shared/pricing';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config';
import { phoneOf, productsCsv } from '../../src/engine/catalog';
import { rng } from '../../src/engine/rng';
import { makeSale, ProductPicker, type Product } from '../../src/engine/workload';

const rows = (csv: string) => csv.split('\n').map((l) => l.split(','));

describe('the products of a run (the CSV HQ imports)', () => {
  const file = productsCsv(3000, 7);
  const body = rows(file.csv).slice(1);
  const header = rows(file.csv)[0]!;

  it('has HQ’s own column names and one row per product', () => {
    expect(header).toEqual([
      'name',
      'barcode',
      'price',
      'cost',
      'currency',
      'category',
      'brand',
      'unit',
      'supplier',
      'stock_alert',
      'receipt_name',
    ]);
    expect(body).toHaveLength(3000);
    expect(file.products).toBe(3000);
    for (const r of body) expect(r).toHaveLength(header.length); // no stray comma inside a cell
  });

  it('every name and every barcode is different, and a barcode is a real EAN-13', () => {
    expect(new Set(body.map((r) => r[0])).size).toBe(3000);
    expect(new Set(body.map((r) => r[1])).size).toBe(3000);
    for (const r of body) {
      const code = r[1]!;
      expect(code).toMatch(/^\d{13}$/);
      let sum = 0;
      for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
      expect(Number(code[12])).toBe((10 - (sum % 10)) % 10);
    }
  });

  it('prices are exact decimals the importer accepts: whole pounds in LBP, two decimals in USD, and a cost below the price', () => {
    for (const r of body) {
      const [, , price, cost, currency] = r;
      if (currency === 'LBP') {
        expect(price).toMatch(/^\d+$/);
        expect(cost).toMatch(/^\d+$/);
        expect(Number(price)).toBeGreaterThanOrEqual(1000);
      } else {
        expect(currency).toBe('USD');
        expect(price).toMatch(/^\d+\.\d\d$/);
        expect(cost).toMatch(/^\d+\.\d\d$/);
      }
      expect(Number(cost)).toBeLessThan(Number(price));
    }
    const usd = body.filter((r) => r[4] === 'USD').length / body.length;
    expect(usd).toBeGreaterThan(0.08);
    expect(usd).toBeLessThan(0.17);
  });

  it('repeats for the same seed and changes with another', () => {
    expect(productsCsv(200, 1).csv).toBe(productsCsv(200, 1).csv);
    expect(productsCsv(200, 1).csv).not.toBe(productsCsv(200, 2).csv);
  });

  it('works for the largest catalog the lab allows (20,000 products, names still different, well under HQ’s 8 MB import limit)', () => {
    const big = productsCsv(20_000, 3);
    expect(
      new Set(
        rows(big.csv)
          .slice(1)
          .map((r) => r[0]),
      ).size,
    ).toBe(20_000);
    expect(big.csv.length).toBeLessThan(4_000_000);
  });

  it('gives every customer of every branch a number of their own', () => {
    const seen = new Set<string>();
    for (let b = 1; b <= 12; b++)
      for (let n = 0; n < 2000; n += 7) {
        const p = phoneOf(b, n);
        expect(p).toMatch(/^(03|70|71|76|78|81)\d{6}$/);
        expect(seen.has(p)).toBe(false);
        seen.add(p);
      }
  });
});

const products: Product[] = Array.from({ length: 500 }, (_, i) => ({
  id: i + 1,
  priceMinor: i % 8 === 0 ? 250 + i : 15_000 + i * 500,
  currency: i % 8 === 0 ? 'USD' : 'LBP',
}));
const pricing = { rate: 90_000, lbpRounding: 5000 };
const mixOf = (over: Record<string, number> = {}) =>
  parseConfig({ traffic: { mix: { cashExact: 0, cashChange: 0, usd: 0, walletSplit: 0, omt: 0, credit: 0, ...over } } }).traffic.mix;

describe('what a till sells', () => {
  it('picks a few products far more than the rest, as a real shop does', () => {
    const picker = new ProductPicker(products);
    const r = rng(3);
    const counts = new Map<number, number>();
    for (let i = 0; i < 20_000; i++) {
      const id = picker.pick(r).id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const top = sorted.slice(0, 50).reduce((n, [, c]) => n + c, 0);
    const all = sorted.reduce((n, [, c]) => n + c, 0);
    expect(top / all).toBeGreaterThan(0.2); // the top tenth of the list makes twice the share an even pick would give it
    expect(sorted.length).toBeGreaterThan(300); // ...but the tail is still sold
  });

  it('prices the cart the way the till does, and every sale body is well formed', () => {
    const picker = new ProductPicker(products);
    const r = rng(5);
    for (let i = 0; i < 300; i++) {
      const s = makeSale(
        r,
        picker,
        pricing,
        mixOf({ cashExact: 1, cashChange: 1, usd: 1, walletSplit: 1, omt: 1, credit: 1 }),
        [900, 901],
        [800],
      );
      const ids = s.body.items.map((x) => x.productId);
      expect(new Set(ids).size).toBe(ids.length); // no product twice in one cart
      expect(ids.length).toBeGreaterThanOrEqual(1);
      expect(ids.length).toBeLessThanOrEqual(8);
      const cart = computeCart({
        rate: pricing.rate,
        lbpRounding: pricing.lbpRounding,
        lines: s.body.items.map((it) => {
          const p = products.find((x) => x.id === it.productId)!;
          return { unitPrice: { amount: p.priceMinor, currency: p.currency }, qty: it.qty };
        }),
      });
      s.body.items.forEach((it, k) => expect(it.unitPriceLbp).toBe(cart.lines[k]!.unitPriceLbp));
      expect(s.key).toMatch(/^[0-9a-f-]{36}$/);
      expect(s.body.clientSaleId).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('pays every kind of sale correctly: exactly, with change, in dollars, split with a wallet, by OMT, and partly on account', () => {
    const picker = new ProductPicker(products);
    const cartTotal = (s: ReturnType<typeof makeSale>) =>
      computeCart({
        rate: pricing.rate,
        lbpRounding: pricing.lbpRounding,
        lines: s.body.items.map((it) => {
          const p = products.find((x) => x.id === it.productId)!;
          return { unitPrice: { amount: p.priceMinor, currency: p.currency }, qty: it.qty };
        }),
      }).totalLbp;
    const lbp = (p: { amount: number; currency: string }) => (p.currency === 'LBP' ? p.amount : (p.amount * pricing.rate) / 100);
    const kinds = ['cashExact', 'cashChange', 'usd', 'walletSplit', 'omt', 'credit'] as const;
    for (const kind of kinds) {
      const r = rng(9);
      for (let i = 0; i < 60; i++) {
        const s = makeSale(r, picker, pricing, mixOf({ [kind]: 1 }), [900, 901], []);
        const total = cartTotal(s);
        const pays = s.body.payments as { method: string; currency: string; amount: number }[];
        const paid = pays.reduce((n, p) => n + lbp(p), 0);
        if (kind === 'cashExact') expect(paid).toBe(total);
        if (kind === 'cashChange') expect(paid).toBeGreaterThan(total);
        if (kind === 'usd') expect(paid).toBeGreaterThanOrEqual(total);
        if (kind === 'walletSplit' && s.kind === 'walletSplit') {
          expect(paid).toBe(total);
          expect(pays.map((p) => p.method)).toEqual(['whish', 'cash']);
        }
        if (kind === 'omt') expect(paid).toBe(total);
        if (kind === 'credit' && s.kind === 'credit') {
          expect(paid).toBeLessThan(total); // the rest is owed
          expect([900, 901]).toContain(s.body.customerId); // only a registered customer may owe
        }
      }
    }
  });

  it('only a plain cash sale to Walk-In is marked for a return, and credit with nobody to owe falls back to cash', () => {
    const picker = new ProductPicker(products);
    const r = rng(2);
    const s = makeSale(r, picker, pricing, mixOf({ cashExact: 1 }), [], []);
    expect(s.plain).toBe(true);
    expect(s.body.customerId).toBeUndefined();
    const withCustomer = makeSale(rng(2), picker, pricing, mixOf({ cashExact: 1 }), [], [800]);
    for (let i = 0; i < 40; i++) {
      const x = makeSale(r, picker, pricing, mixOf({ cashExact: 1 }), [], [800]);
      expect(x.plain).toBe(x.body.customerId === undefined);
    }
    expect(withCustomer.kind).toBe('cashExact');
    const noOne = makeSale(r, picker, pricing, mixOf({ credit: 1 }), [], []);
    expect(noOne.kind).toBe('cashExact');
    expect(noOne.body.customerId).toBeUndefined();
  });

  it('follows the mix: with only OMT in the mix every sale is OMT', () => {
    const picker = new ProductPicker(products);
    const r = rng(4);
    for (let i = 0; i < 40; i++) expect(makeSale(r, picker, pricing, mixOf({ omt: 5 }), [], []).kind).toBe('omt');
  });
});
