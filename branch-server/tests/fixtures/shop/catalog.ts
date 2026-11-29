import { rng } from '../../load/lib';
import { CATEGORIES, FIRST_NAMES, LAST_NAMES, MOBILE_PREFIXES, SIZES, SUPPLIERS } from './vocab';

// The products and customers of a generated shop (tests/fixtures/shop): pure data, no database, the same seed always gives the same shop.
// Shaped like a real Lebanese supermarket catalog: thousands of products, English and Arabic names, prices in LBP and in USD, weighed goods in
// kg, a few barcodes shared by two products (the legacy data has them), some with no barcode, stock levels and low-stock alerts.

export type ProductSpec = {
  name: string;
  barcode: string;
  currency: 'USD' | 'LBP';
  /** LBP in whole LBP, USD in cents (rule 1). */
  priceMinor: number;
  costMinor: number;
  category: string;
  brand: string | null;
  supplier: string;
  unit: 'Piece' | 'KG' | 'Box';
  /** Opening stock in thousandths (rule: quantities are integer thousandths). */
  stockMilli: number;
  alertMilli: number | null;
  active: boolean;
};
export type CustomerSpec = { name: string; phone: string; onCredit: boolean };
export type Catalog = { categories: string[]; brands: string[]; suppliers: string[]; products: ProductSpec[]; customers: CustomerSpec[] };

export type CatalogOptions = { products: number; customers: number; seed: number; rate?: number };

const MODIFIERS = ['', 'Family Pack', 'Value Pack', 'Light', 'Extra', 'Mini', 'Twin Pack', 'Premium', 'Classic', 'Select'];
const ORIGINS = ['', 'Lebanese', 'Imported', 'Organic', 'Premium', 'Local', 'Baladi', 'Selected'];

/** EAN-13 check digit (rule 8 says checksums are advisory when READING; the generated codes are valid so scanners-style tests behave). */
export function eanCheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10;
}

export function generateCatalog(opts: CatalogOptions): Catalog {
  const r = rng(opts.seed);
  const rate = opts.rate ?? 90_000;

  // Every combination of item, brand and size, then a shuffle, so any number of products is a fair sample of the whole.
  type Combo = { cat: number; item: number; brand: string; size: string; modifier: string };
  const pool: Combo[] = [];
  const rounds = Math.max(1, Math.ceil(opts.products / 4000));
  for (let round = 0; round < Math.min(rounds + 1, MODIFIERS.length); round++) {
    CATEGORIES.forEach((c, ci) =>
      c.items.forEach(([, , sizeSet], ii) => {
        for (const brand of c.brands) {
          const sizes = SIZES[sizeSet];
          for (const size of sizes) {
            const modifier = c.byWeight ? (ORIGINS[round] ?? '') : (MODIFIERS[round] ?? '');
            if (c.byWeight && round >= ORIGINS.length) continue;
            pool.push({ cat: ci, item: ii, brand, size, modifier });
          }
        }
      }),
    );
  }
  // Fisher-Yates with the seeded generator.
  for (let i = pool.length - 1; i > 0; i--) {
    const j = r.int(0, i);
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }

  const usedNames = new Set<string>();
  const usedBarcodes: string[] = [];
  const barcodeSet = new Set<string>();
  const products: ProductSpec[] = [];
  const brandSet = new Set<string>();

  const makeBarcode = (): string => {
    const roll = r.next();
    if (roll < 0.06) return ''; // no barcode (weighed goods are filled in below too)
    if (roll < 0.11) {
      // a shop's own short code
      return String(r.int(1000, 9_999_999));
    }
    if (roll < 0.16) {
      const body = '5' + String(r.int(0, 999_999)).padStart(6, '0'); // EAN-8: 7 digits + check
      return body + eanCheckDigit(body);
    }
    const body = '528' + String(r.int(0, 999_999_999)).padStart(9, '0'); // EAN-13 with the Lebanese prefix
    return body + eanCheckDigit(body);
  };

  for (const combo of pool) {
    if (products.length >= opts.products) break;
    const cat = CATEGORIES[combo.cat]!;
    const [en, ar] = cat.items[combo.item]!;
    const arabic = r.next() < 0.38;
    const base = arabic ? ar : en;
    const parts = [combo.brand, base, combo.modifier && !arabic ? combo.modifier : '', combo.size].filter(Boolean);
    // An Arabic name keeps the brand in Latin letters, as shops write it ("حليب Almarai 1L").
    const name = (arabic ? [base, combo.brand, combo.size] : parts).filter(Boolean).join(' ').trim();
    const full = combo.modifier && arabic ? `${name} ${combo.modifier}` : name;
    if (usedNames.has(full)) continue;
    usedNames.add(full);

    const unit: ProductSpec['unit'] = cat.byWeight ? 'KG' : combo.size.includes('pcs') && r.next() < 0.15 ? 'Box' : 'Piece';
    const usd = r.next() < cat.usdShare;
    // Price: log-uniform inside the category's range, so cheap things are more common than dear ones.
    const lo = Math.log(cat.lbp[0]);
    const hi = Math.log(cat.lbp[1]);
    let lbp = Math.exp(lo + r.next() * (hi - lo));
    if (/1kg|2L|5L|1.5L|24 pcs/.test(combo.size)) lbp *= 1.6; // bigger packs cost more
    const step = lbp >= 100_000 ? 5_000 : 1_000;
    lbp = Math.max(step, Math.round(lbp / step) * step);
    const priceMinor = usd ? Math.max(25, Math.round(((lbp / rate) * 100) / 5) * 5) : lbp;
    const marginPct = 8 + r.int(0, 30); // the shop's margin: 8% to 38% of the price
    const costMinor = Math.max(1, Math.round((priceMinor * (100 - marginPct)) / 100));

    let barcode = cat.byWeight ? '' : makeBarcode();
    // A few barcodes are shared by two products (the old system allowed it): reuse an earlier one now and then.
    if (barcode === '' && !cat.byWeight && usedBarcodes.length > 0 && r.next() < 0.1)
      barcode = usedBarcodes[r.int(0, usedBarcodes.length - 1)]!;
    else if (barcode !== '' && usedBarcodes.length > 20 && r.next() < 0.012) barcode = usedBarcodes[r.int(0, usedBarcodes.length - 1)]!;
    if (barcode !== '' && !barcodeSet.has(barcode)) {
      barcodeSet.add(barcode);
      usedBarcodes.push(barcode);
    }

    const weighed = unit === 'KG';
    const stockMilli = r.next() < 0.03 ? 0 : weighed ? r.int(3, 80) * 1000 + r.int(0, 3) * 250 : r.int(5, 220) * 1000;
    const alertMilli = r.next() < 0.4 ? (weighed ? r.int(2, 10) * 1000 : r.int(3, 20) * 1000) : null;
    if (combo.brand) brandSet.add(combo.brand);
    products.push({
      name: full,
      barcode,
      currency: usd ? 'USD' : 'LBP',
      priceMinor,
      costMinor,
      category: cat.name,
      brand: combo.brand || null,
      supplier: SUPPLIERS[r.int(0, SUPPLIERS.length - 1)]!,
      unit,
      stockMilli,
      alertMilli,
      active: r.next() > 0.03,
    });
  }

  // Customers: a first and a last name, some in Arabic letters, a Lebanese mobile number nobody else has. About one in five buys on account.
  const customers: CustomerSpec[] = [];
  const phones = new Set<string>();
  while (customers.length < opts.customers) {
    const f = FIRST_NAMES[r.int(0, FIRST_NAMES.length - 1)]!;
    const l = LAST_NAMES[r.int(0, LAST_NAMES.length - 1)]!;
    const arabic = r.next() < 0.3;
    const prefix = MOBILE_PREFIXES[r.int(0, MOBILE_PREFIXES.length - 1)]!;
    const phone = prefix + String(r.int(0, 999_999)).padStart(6, '0');
    if (phones.has(phone)) continue;
    phones.add(phone);
    customers.push({ name: arabic ? `${f[1]} ${l[1]}` : `${f[0]} ${l[0]}`, phone, onCredit: r.next() < 0.2 });
  }

  return {
    categories: CATEGORIES.map((c) => c.name),
    brands: [...brandSet].sort(),
    suppliers: [...SUPPLIERS],
    products,
    customers,
  };
}
