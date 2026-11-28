import { describe, expect, it } from 'vitest';
import { IMPORT_TEMPLATE, importActionText, parseAlert, phoneText } from '../../web/src/lib/format';
import { blank, fromProduct, productBody, type Form } from '../../web/src/lib/productForm';

// The catalog and customers pages of the HQ screen (docs/18): the product form's logic, apart from the screen. Money is read exactly (no floats),
// a wrong form says what is wrong, and a product shown in the form saves as the same product.
const form = (over: Partial<Form>): Form => ({ ...blank(), name: 'Olive Oil 1L', price: '5.50', ...over });
const problem = (f: Form) => {
  const r = productBody(f);
  return r.ok ? null : r.problem;
};

describe('the product form', () => {
  it('turns what is typed into the exact body HQ expects', () => {
    const r = productBody(
      form({
        barcode: ' 5287000100011 ',
        cost: '3.5',
        categoryId: '4',
        brandId: '',
        unitId: '2',
        supplierId: '9',
        alert: '10',
        expiry: '2027-03-01',
        receiptName: ' Olive Oil ',
      }),
    );
    expect(r).toEqual({
      ok: true,
      body: {
        name: 'Olive Oil 1L',
        receiptName: 'Olive Oil',
        barcode: '5287000100011',
        currency: 'USD',
        priceMinor: 550,
        costMinor: 350,
        categoryId: 4,
        brandId: null,
        unitId: 2,
        supplierId: 9,
        stockAlert: 10,
        expiryDate: '2027-03-01',
      },
    });
  });

  it('reads lira as whole numbers and dollars with at most two decimals, never as a float', () => {
    expect(productBody(form({ currency: 'LBP', price: '450,000', cost: '300000' }))).toMatchObject({
      ok: true,
      body: { currency: 'LBP', priceMinor: 450000, costMinor: 300000 },
    });
    expect(problem(form({ currency: 'LBP', price: '450000.5' }))).toContain('whole number of lira');
    expect(problem(form({ price: '5.555' }))).toContain('like 5.50');
    expect(problem(form({ price: '' }))).toContain('price');
    expect(problem(form({ price: '5,5' }))).toContain('like 5.50'); // a decimal comma is not read as 55
    expect(problem(form({ price: '1,50' }))).not.toBeNull();
    expect(productBody(form({ price: '1,500.50' }))).toMatchObject({ ok: true, body: { priceMinor: 150050 } });
    expect(productBody(form({ currency: 'LBP', price: '1,250,000' }))).toMatchObject({ ok: true, body: { priceMinor: 1250000 } });
    expect(productBody(form({ price: '0.07' }))).toMatchObject({ ok: true, body: { priceMinor: 7 } }); // 0.07 is 7 cents exactly
    expect(productBody(form({ price: '1.10' }))).toMatchObject({ ok: true, body: { priceMinor: 110 } });
  });

  it('wants a name, a clean cost, and a stock alert HQ can keep', () => {
    expect(problem(form({ name: '   ' }))).toBe('Give the product a name.');
    expect(problem(form({ cost: 'abc' }))).toContain('cost');
    expect(problem(form({ alert: '1.2345' }))).toContain('stock alert');
    expect(problem(form({ alert: '-1' }))).toContain('stock alert');
    expect(productBody(form({ alert: '' }))).toMatchObject({ ok: true, body: { stockAlert: null } }); // empty: never alert
    expect(productBody(form({ alert: '2.5' }))).toMatchObject({ ok: true, body: { stockAlert: 2.5 } });
  });

  it('leaves the receipt name and the expiry empty as "none"', () => {
    expect(productBody(form({ receiptName: '  ', expiry: '' }))).toMatchObject({ ok: true, body: { receiptName: null, expiryDate: null } });
  });

  it('shows a product back in the form, and the same form saves the same product', () => {
    const product = {
      name: 'Basmati Rice 5kg',
      receiptName: 'Basmati Rice 5kg',
      receiptNameManual: false,
      barcode: '7000002',
      currency: 'USD' as const,
      priceMinor: 1599,
      costMinor: 1200,
      categoryId: 3,
      brandId: null,
      unitId: 1,
      supplierId: 5,
      stockAlert: 4.5,
      expiryDate: '2027-01-31',
    };
    const f = fromProduct(product);
    expect(f.price).toBe('15.99');
    expect(f.receiptName).toBe(''); // made from the name, not typed: it stays "made from the name"
    expect(productBody(f)).toMatchObject({
      ok: true,
      body: {
        name: 'Basmati Rice 5kg',
        priceMinor: 1599,
        costMinor: 1200,
        categoryId: 3,
        brandId: null,
        unitId: 1,
        supplierId: 5,
        stockAlert: 4.5,
        expiryDate: '2027-01-31',
        receiptName: null,
      },
    });
    expect(fromProduct({ ...product, receiptNameManual: true, receiptName: 'Rice 5kg' }).receiptName).toBe('Rice 5kg');
    const lbp = fromProduct({ ...product, currency: 'LBP', priceMinor: 450000, costMinor: 0, stockAlert: null });
    expect(lbp).toMatchObject({ price: '450000', cost: '0', alert: '' });
  });
});

describe('the other catalog and customer helpers', () => {
  it('reads a stock alert: empty is none, up to three decimals', () => {
    expect(parseAlert('')).toEqual({ ok: true, value: null });
    expect(parseAlert('  ')).toEqual({ ok: true, value: null });
    expect(parseAlert('12')).toEqual({ ok: true, value: 12 });
    expect(parseAlert('0.001')).toEqual({ ok: true, value: 0.001 });
    for (const bad of ['0.0001', '-1', '1e3', '1,5', 'abc', '1.']) expect(parseAlert(bad), bad).toEqual({ ok: false });
  });

  it('shows a phone key the way a person reads a number', () => {
    expect(phoneText('96171123456')).toBe('+961 71 123 456');
    expect(phoneText('9613123456')).toBe('+961 3 123 456');
    expect(phoneText('4915112345678')).toBe('+4915112345678'); // not a Lebanese number: shown as it is
  });

  it('gives a spreadsheet template with the columns the import reads and one example row', () => {
    const [header, example] = IMPORT_TEMPLATE.trim().split(/\r?\n/);
    expect(header).toBe('name,barcode,price,cost,currency,category,brand,unit,supplier,stock_alert,receipt_name');
    expect(example!.split(',')).toHaveLength(header!.split(',').length);
  });

  it('says in words what an import row does', () => {
    expect(importActionText('create')).toBe('New product');
    expect(importActionText('error')).toContain('not imported');
    expect(importActionText('something-new')).toBe('something-new');
  });
});
