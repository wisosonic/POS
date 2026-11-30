import { rng } from './rng';

// The products of a run, as the CSV HQ imports (cloud-hq `POST /products/import`, up to 20,000 rows in one transaction). Invented, but shaped like a supermarket's:
// a long tail of cheap goods, prices in LBP (whole pounds, mostly in steps of 1,000 or 5,000) and a few in USD (cents), a cost under the price, a barcode on each.
// Every name is different (they are built from a position in a list, not drawn at random), so the import never meets a duplicate.

const CATEGORIES = [
  'Dairy',
  'Bakery',
  'Beverages',
  'Snacks',
  'Canned Food',
  'Rice and Pasta',
  'Oils',
  'Spices',
  'Sweets',
  'Coffee and Tea',
  'Cleaning',
  'Personal Care',
  'Baby',
  'Frozen',
  'Household',
  'Stationery',
];
const ITEMS = [
  'Classic',
  'Select',
  'Family',
  'Premium',
  'Light',
  'Extra',
  'Fresh',
  'Gold',
  'Original',
  'Mini',
  'Value',
  'Deluxe',
  'Natural',
  'Crunchy',
  'Smooth',
  'Spicy',
  'Sweet',
  'Salted',
  'Organic',
  'Double',
];
const BRANDS = [
  'Cedar',
  'Phoenicia',
  'Baalbek',
  'Mount Lebanon',
  'Beirut',
  'Tyre',
  'Saida',
  'Byblos',
  'Zahle',
  'Tripoli',
  'Jounieh',
  'Bekaa',
  'Levant',
  'Orient',
  'Chouf',
  'Koura',
  'Metn',
  'Hamra',
  'Verdun',
  'Achrafieh',
];
const SIZES = ['100g', '250g', '500g', '1kg', '1L'];
const SUPPLIERS = ['North Trading', 'Coast Distribution', 'Bekaa Foods', 'City Wholesale', 'Mountain Imports', 'Port Supplies'];

/** EAN-13 check digit. */
function ean13(body12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body12[i]) * (i % 2 === 0 ? 1 : 3);
  return body12 + String((10 - (sum % 10)) % 10);
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export type CatalogFile = { csv: string; products: number };

export function productsCsv(count: number, seed: number): CatalogFile {
  const r = rng(seed).fork('catalog');
  const rows = ['name,barcode,price,cost,currency,category,brand,unit,supplier,stock_alert,receipt_name'];
  for (let n = 0; n < count; n++) {
    // The position in the lists decides the name, so two products never share one.
    let k = n;
    const brand = BRANDS[k % BRANDS.length]!;
    k = Math.floor(k / BRANDS.length);
    const category = CATEGORIES[k % CATEGORIES.length]!;
    k = Math.floor(k / CATEGORIES.length);
    const item = ITEMS[k % ITEMS.length]!;
    k = Math.floor(k / ITEMS.length);
    const size = SIZES[k % SIZES.length]!;
    k = Math.floor(k / SIZES.length);
    const name = `${brand} ${item} ${category} ${size}${k > 0 ? ` ${k + 1}` : ''}`;
    const usd = r.next() < 0.12;
    // Log-uniform between 15,000 and 1,500,000 LBP: cheap things are common.
    const lbp = Math.exp(Math.log(15_000) + r.next() * (Math.log(1_500_000) - Math.log(15_000)));
    const step = lbp >= 100_000 ? 5000 : 1000;
    const priceLbp = Math.max(step, Math.round(lbp / step) * step);
    const margin = 0.62 + r.next() * 0.3;
    let price: string;
    let cost: string;
    if (usd) {
      const cents = Math.max(25, Math.round(((priceLbp / 90_000) * 100) / 5) * 5);
      price = (cents / 100).toFixed(2);
      cost = (Math.max(1, Math.round(cents * margin)) / 100).toFixed(2);
    } else {
      price = String(priceLbp);
      cost = String(Math.max(1, Math.round(priceLbp * margin)));
    }
    const barcode = ean13('528' + String(1_000_000_00 + n).padStart(9, '0'));
    rows.push(
      [name, barcode, price, cost, usd ? 'USD' : 'LBP', category, brand, '', SUPPLIERS[n % SUPPLIERS.length]!, '', '']
        .map(csvCell)
        .join(','),
    );
  }
  return { csv: rows.join('\n'), products: count };
}

/** A Lebanese mobile number nobody else has (the connected branch needs a phone for a sale on account, docs/15 §7.1). */
export function phoneOf(branchIndex: number, n: number): string {
  const prefixes = ['03', '70', '71', '76', '78', '81'];
  // branch 1 gets numbers 100000-119999, branch 2 120000-139999, and so on: different branches never share one.
  return prefixes[(branchIndex + n) % prefixes.length]! + String(100_000 + branchIndex * 20_000 + n);
}
