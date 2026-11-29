import { describe, it, expect } from 'vitest';
import { toReceiptName } from '@pos/shared';
import { eanCheckDigit, generateCatalog } from '../fixtures/shop/catalog';
import { CATEGORIES } from '../fixtures/shop/vocab';

// The generated shop's products and customers (tests/fixtures/shop, docs/09 §7): they must look like a real catalog, or the load test and the
// query-plan tests that use them prove nothing.
const big = generateCatalog({ products: 8000, customers: 600, seed: 1 });
const ARABIC = /[؀-ۿ]/;
const isValidEan = (code: string) => /^\d{8}$|^\d{13}$/.test(code) && eanCheckDigit(code.slice(0, -1)) === Number(code.slice(-1));

describe('US-test-data: a generated catalog', () => {
  it('the check digit is the real EAN rule', () => {
    expect(eanCheckDigit('590123412345')).toBe(7); // 5901234123457, the standard textbook example
    expect(eanCheckDigit('400638133393')).toBe(1); // 4006381333931
  });

  it('is the same for the same seed and different for another', () => {
    expect(generateCatalog({ products: 300, customers: 20, seed: 7 })).toEqual(generateCatalog({ products: 300, customers: 20, seed: 7 }));
    expect(generateCatalog({ products: 300, customers: 20, seed: 8 }).products[0]).not.toEqual(
      generateCatalog({ products: 300, customers: 20, seed: 7 }).products[0],
    );
  });

  it('makes as many products as asked, each with its own name, from a few hundred to many thousands', () => {
    for (const n of [50, 2000, 8000]) {
      const c = generateCatalog({ products: n, customers: 10, seed: 3 });
      expect(c.products).toHaveLength(n);
      expect(new Set(c.products.map((p) => p.name)).size).toBe(n);
    }
  });

  it('covers every category, with weighed goods in kg', () => {
    expect(new Set(big.products.map((p) => p.category)).size).toBe(CATEGORIES.length);
    const weighed = big.products.filter((p) => p.unit === 'KG');
    expect(weighed.length).toBeGreaterThan(20);
    expect(weighed.every((p) => ['Fruits & Vegetables', 'Meat & Deli'].includes(p.category))).toBe(true);
    expect(weighed.every((p) => p.barcode === '')).toBe(true); // sold from the scale, no code on the shelf
  });

  it('about two in five names are in Arabic (brands stay in Latin letters), and every one still prints in ASCII on a receipt', () => {
    const arabic = big.products.filter((p) => ARABIC.test(p.name));
    expect(arabic.length / big.products.length).toBeGreaterThan(0.3);
    expect(arabic.length / big.products.length).toBeLessThan(0.5);
    for (const p of big.products.slice(0, 2000)) expect(toReceiptName({ name: p.name })).toMatch(/^[\x20-\x7e]*$/);
  });

  it('barcodes are a realistic mix: mostly valid EAN-13, some EAN-8, some short shop codes, some none, a few shared', () => {
    const codes = big.products.map((p) => p.barcode);
    const present = codes.filter(Boolean);
    expect(present.filter((c) => c.length === 13 && isValidEan(c)).length / present.length).toBeGreaterThan(0.75);
    expect(present.some((c) => c.length === 8 && isValidEan(c))).toBe(true);
    expect(present.some((c) => c.length >= 4 && c.length <= 7)).toBe(true);
    expect(codes.filter((c) => c === '').length).toBeGreaterThan(big.products.length * 0.05);
    const counts = new Map<string, number>();
    for (const c of present) counts.set(c, (counts.get(c) ?? 0) + 1);
    const shared = [...counts.values()].filter((v) => v > 1).length;
    expect(shared).toBeGreaterThan(0); // the old system allowed duplicates, so lookups must cope (rule 18)
    expect(shared / present.length).toBeLessThan(0.05);
  });

  it('prices are whole numbers: LBP in whole pounds, USD in cents, and a cost below the price', () => {
    for (const p of big.products) {
      expect(Number.isInteger(p.priceMinor) && p.priceMinor > 0).toBe(true);
      expect(Number.isInteger(p.costMinor) && p.costMinor > 0 && p.costMinor < p.priceMinor).toBe(true);
      if (p.currency === 'LBP') expect(p.priceMinor).toBeGreaterThanOrEqual(1000);
    }
    const usd = big.products.filter((p) => p.currency === 'USD').length / big.products.length;
    expect(usd).toBeGreaterThan(0.05);
    expect(usd).toBeLessThan(0.25);
  });

  it('stock: whole thousandths, a few at zero, about two in five with a low-stock alert, a few hidden products', () => {
    for (const p of big.products) {
      expect(Number.isInteger(p.stockMilli) && p.stockMilli >= 0).toBe(true);
      if (p.alertMilli !== null) expect(Number.isInteger(p.alertMilli) && p.alertMilli > 0).toBe(true);
    }
    const share = (f: (p: (typeof big.products)[number]) => boolean) => big.products.filter(f).length / big.products.length;
    expect(share((p) => p.stockMilli === 0)).toBeGreaterThan(0.01);
    expect(share((p) => p.stockMilli === 0)).toBeLessThan(0.08);
    expect(share((p) => p.alertMilli !== null)).toBeGreaterThan(0.3);
    expect(share((p) => !p.active)).toBeGreaterThan(0.005);
    expect(share((p) => !p.active)).toBeLessThan(0.08);
  });

  it('customers have their own Lebanese mobile number, a mix of Latin and Arabic names, and about one in five buys on account', () => {
    expect(new Set(big.customers.map((c) => c.phone)).size).toBe(big.customers.length);
    for (const c of big.customers) expect(c.phone).toMatch(/^(03|70|71|76|78|79|81)\d{6}$/);
    expect(big.customers.some((c) => ARABIC.test(c.name))).toBe(true);
    expect(big.customers.some((c) => !ARABIC.test(c.name))).toBe(true);
    const credit = big.customers.filter((c) => c.onCredit).length / big.customers.length;
    expect(credit).toBeGreaterThan(0.1);
    expect(credit).toBeLessThan(0.3);
  });
});
