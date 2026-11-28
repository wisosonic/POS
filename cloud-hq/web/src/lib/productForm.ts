import { minorText, parseAlert, parseMinorStrict } from './format';

// The product form's logic, apart from the screen so it can be tested without a browser: a product as a form of text, and the form back as
// what HQ is sent. Money is read exactly (no floats), and a form that is wrong says what is wrong in a sentence.

/** The fields of a product the form shows (HQ's product, as the screen reads it). */
export type ProductLike = {
  name: string;
  receiptName: string | null;
  receiptNameManual: boolean;
  barcode: string;
  currency: 'USD' | 'LBP';
  priceMinor: number;
  costMinor: number;
  categoryId: number | null;
  brandId: number | null;
  unitId: number | null;
  supplierId: number | null;
  stockAlert: number | null;
  expiryDate: string | null;
};

export type Form = {
  name: string;
  receiptName: string;
  barcode: string;
  currency: 'USD' | 'LBP';
  price: string;
  cost: string;
  categoryId: string;
  brandId: string;
  unitId: string;
  supplierId: string;
  alert: string;
  expiry: string;
};

export const blank = (): Form => ({
  name: '',
  receiptName: '',
  barcode: '',
  currency: 'USD',
  price: '',
  cost: '0',
  categoryId: '',
  brandId: '',
  unitId: '',
  supplierId: '',
  alert: '',
  expiry: '',
});

export const fromProduct = (p: ProductLike): Form => ({
  name: p.name,
  receiptName: p.receiptNameManual ? (p.receiptName ?? '') : '',
  barcode: p.barcode,
  currency: p.currency,
  price: minorText(p.priceMinor, p.currency),
  cost: minorText(p.costMinor, p.currency),
  categoryId: p.categoryId === null ? '' : String(p.categoryId),
  brandId: p.brandId === null ? '' : String(p.brandId),
  unitId: p.unitId === null ? '' : String(p.unitId),
  supplierId: p.supplierId === null ? '' : String(p.supplierId),
  alert: p.stockAlert === null ? '' : String(p.stockAlert),
  expiry: p.expiryDate ?? '',
});

export const toId = (v: string): number | null => (v === '' ? null : Number(v));

/** What the form says as a body for HQ, or the sentence that says what is wrong. Money is read exactly: no floats. */
export function productBody(f: Form): { ok: true; body: Record<string, unknown> } | { ok: false; problem: string } {
  if (!f.name.trim()) return { ok: false, problem: 'Give the product a name.' };
  const price = parseMinorStrict(f.price, f.currency);
  if (price === null)
    return {
      ok: false,
      problem: f.currency === 'USD' ? 'The price is an amount like 5.50.' : 'The price is a whole number of lira, like 450000.',
    };
  const cost = parseMinorStrict(f.cost, f.currency);
  if (cost === null)
    return {
      ok: false,
      problem:
        f.currency === 'USD' ? 'The cost is an amount like 3.50 (0 if unknown).' : 'The cost is a whole number of lira (0 if unknown).',
    };
  const alert = parseAlert(f.alert);
  if (!alert.ok) return { ok: false, problem: 'The stock alert is a number with at most three decimals, or empty for no alert.' };
  return {
    ok: true,
    body: {
      name: f.name.trim(),
      receiptName: f.receiptName.trim() || null,
      barcode: f.barcode.trim(),
      currency: f.currency,
      priceMinor: price,
      costMinor: cost,
      categoryId: toId(f.categoryId),
      brandId: toId(f.brandId),
      unitId: toId(f.unitId),
      supplierId: toId(f.supplierId),
      stockAlert: alert.value,
      expiryDate: f.expiry.trim() || null,
    },
  };
}
