import { type Page } from '@playwright/test';
import { ADMIN, apiAs, expect, signIn, test } from './helpers';

// The catalog pages of the HQ screen in a real browser (docs/18): products, the price each shop sells at, the four lists, a spreadsheet import, and
// what a viewer can and cannot do. Self-contained: it makes its own shop, lists and products through the API. No product is left with a stock alert
// (the purchasing specs that run after this one count the products that have one).
test.describe.configure({ mode: 'serial' });

const open = async (page: Page, tab?: string) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await page.getByRole('link', { name: 'Catalog', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Catalog', level: 1 })).toBeVisible();
  if (tab) await page.getByRole('tab', { name: tab }).click();
};
const row = (page: Page, name: string) => page.getByTestId('product-row').filter({ hasText: name });

test('set-up: a shop, lists and two products', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  expect((await api.post('/branches', { code: 'CAT', name: 'Catalog Shop', kind: 'sale' })).status()).toBe(201);
  const made = async (path: string, body: object) => ((await (await api.post(path, body)).json()) as { id: number }).id;
  const pantry = await made('/categories', { name: 'Pantry' });
  const cleaning = await made('/categories', { name: 'Cleaning' });
  await made('/brands', { name: 'Al Wadi' });
  await made('/units', { name: 'Jar', fractional: false });
  await made('/suppliers', { name: 'Levant Foods' });
  const product = (name: string, barcode: string, data: object) => api.post('/products', { name, barcode, ...data });
  expect(
    (await product('Tahini Jar 400g', '6100001', { priceMinor: 450, costMinor: 300, currency: 'USD', categoryId: pantry })).status(),
  ).toBe(201);
  expect(
    (await product('Cedar Soap Bar', '6100002', { priceMinor: 120000, costMinor: 80000, currency: 'LBP', categoryId: cleaning })).status(),
  ).toBe(201);
});

test('the products are found by name or barcode, narrowed by category, and shown in their own currency', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('product-row')).toHaveCount(2);
  await expect(row(page, 'Tahini Jar 400g')).toContainText('$4.50');
  await expect(row(page, 'Tahini Jar 400g')).toContainText('Pantry');
  await expect(row(page, 'Cedar Soap Bar')).toContainText('120,000 L.L.');

  await page.getByLabel('Find a product (name or barcode)').fill('tahini');
  await expect(page.getByTestId('product-row')).toHaveCount(1);
  await page.getByLabel('Find a product (name or barcode)').fill('6100002');
  await expect(row(page, 'Cedar Soap Bar')).toBeVisible();
  await page.getByLabel('Find a product (name or barcode)').fill('nothing like this');
  await expect(page.getByText('No product matches.')).toBeVisible();
  await page.getByLabel('Find a product (name or barcode)').fill('');
  await page.getByRole('combobox', { name: /^Category/ }).selectOption({ label: 'Cleaning' });
  await expect(page.getByTestId('product-row')).toHaveCount(1);
  await expect(row(page, 'Cedar Soap Bar')).toBeVisible();
});

test('a new product: a wrong form says what is wrong, a decimal comma is not read as 55, and a taken barcode is refused', async ({
  page,
}) => {
  await open(page);
  await page.getByRole('button', { name: 'New product' }).click();
  await expect(page.getByRole('heading', { name: 'New product', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Add the product' }).click();
  await expect(page.getByRole('alert')).toContainText('Give the product a name.');
  await page.getByLabel('Name', { exact: true }).fill('Zaatar Mix 250g');
  await page.getByLabel('Barcode').fill('6100003');
  await page.getByLabel(/^Selling price/).fill('5,5');
  await page.getByRole('button', { name: 'Add the product' }).click();
  await expect(page.getByRole('alert')).toContainText('like 5.50'); // "5,5" would otherwise be 55 dollars in every shop
  await page.getByLabel(/^Selling price/).fill('5.50');
  await page.getByRole('combobox', { name: /^Category/ }).selectOption({ label: 'Pantry' });
  await page.getByRole('combobox', { name: /^Unit/ }).selectOption({ label: 'Jar' });
  await page.getByRole('button', { name: 'Add the product' }).click();
  await expect(page.getByRole('heading', { name: 'Catalog', level: 1 })).toBeVisible();
  await expect(row(page, 'Zaatar Mix 250g')).toContainText('$5.50');

  await page.getByRole('button', { name: 'New product' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Another Zaatar');
  await page.getByLabel('Barcode').fill('6100003'); // already the zaatar's
  await page.getByLabel(/^Selling price/).fill('1');
  await page.getByRole('button', { name: 'Add the product' }).click();
  await expect(page.getByRole('alert')).toBeVisible(); // HQ explains the refusal in its own words
  await expect(page.getByRole('heading', { name: 'New product', level: 1 })).toBeVisible(); // nothing was added
});

test('a product is changed, given a stock alert and taking it away again, retired and put back on sale', async ({ page }) => {
  await open(page);
  await row(page, 'Zaatar Mix 250g').getByRole('button', { name: /^Open/ }).click();
  await page.getByLabel(/^Selling price/).fill('6.25');
  await page.getByLabel('Stock alert').fill('3');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved. Every connected branch receives the change.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/^Selling price/)).toHaveValue('6.25');
  await expect(page.getByLabel('Stock alert')).toHaveValue('3');

  await page.getByLabel('Stock alert').fill('1.2345'); // four decimals
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alert')).toContainText('stock alert');
  await page.getByLabel('Stock alert').fill(''); // no alert: nothing is left behind for the purchasing suggestions
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved. Every connected branch receives the change.')).toBeVisible();

  await page.getByRole('button', { name: 'Retire the product' }).click();
  await expect(page.getByText('The product is retired.')).toBeVisible();
  await expect(page.getByText('This product is retired')).toBeVisible();
  await page.getByRole('button', { name: /All products/ }).click();
  await expect(row(page, 'Zaatar Mix 250g')).toHaveCount(0); // not in the list of what is on sale
  await page.getByRole('combobox', { name: /^Show/ }).selectOption({ label: 'Retired' });
  await expect(row(page, 'Zaatar Mix 250g')).toContainText('retired');
  await row(page, 'Zaatar Mix 250g').getByRole('button', { name: /^Open/ }).click();
  await page.getByRole('button', { name: 'Put it on sale again' }).click();
  await expect(page.getByText('The product is on sale again.')).toBeVisible();
});

test('a shop can sell a product at its own price, and go back to the product price', async ({ page }) => {
  await open(page);
  await row(page, 'Tahini Jar 400g').getByRole('button', { name: /^Open/ }).click();
  const shop = page.getByTestId('branch-price-row').filter({ hasText: 'Catalog Shop' });
  await expect(shop).toContainText('$4.50');
  await expect(shop).toContainText('product price');

  await page.getByLabel('Own price at Catalog Shop').fill('4,5');
  await page.getByRole('button', { name: 'Set price' }).click();
  await expect(page.getByRole('alert')).toContainText('like 5.50'); // the same guard as the product price
  await page.getByLabel('Own price at Catalog Shop').fill('4.00');
  await page.getByRole('button', { name: 'Set price' }).click();
  await expect(shop).toContainText('$4.00');
  await expect(shop).toContainText('own price');
  await page.reload();
  await expect(page.getByTestId('branch-price-row').filter({ hasText: 'Catalog Shop' })).toContainText('$4.00');

  await page.getByRole('button', { name: 'Use the product price at Catalog Shop' }).click();
  await expect(shop).toContainText('$4.50');
  await expect(shop).toContainText('product price');
});

test('the lists: add, a name already in use is refused, rename, a unit sold in parts, a supplier with a phone', async ({ page }) => {
  await open(page, 'Lists');
  const categories = page.getByRole('region', { name: 'Categories' });
  await categories.getByLabel('New category').fill('Frozen');
  await categories.getByRole('button', { name: 'Add category' }).click();
  await expect(categories.getByTestId('categories-row').filter({ hasText: 'Frozen' })).toBeVisible();

  await categories.getByLabel('New category').fill('frozen');
  await categories.getByRole('button', { name: 'Add category' }).click();
  await expect(categories.getByRole('alert')).toContainText('already');

  await categories.getByRole('button', { name: 'Change Frozen' }).click();
  await categories.getByLabel('Name of category').fill('Frozen Foods');
  await categories.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(categories.getByTestId('categories-row').filter({ hasText: 'Frozen Foods' })).toBeVisible();

  const units = page.getByRole('region', { name: 'Units' });
  await units.getByLabel('New unit').fill('Kilo');
  await units.getByLabel(/Can be sold in parts/).check();
  await units.getByRole('button', { name: 'Add unit' }).click();
  await expect(units.getByTestId('units-row').filter({ hasText: 'Kilo' })).toContainText('sold in parts');
  await expect(units.getByTestId('units-row').filter({ hasText: 'Jar' })).toContainText('sold whole');

  const suppliers = page.getByRole('region', { name: 'Suppliers' });
  await suppliers.getByLabel('New supplier', { exact: true }).fill('Beirut Dry Goods');
  await suppliers.getByLabel('New supplier: phone').fill('01 234 567');
  await suppliers.getByRole('button', { name: 'Add supplier' }).click();
  await expect(suppliers.getByTestId('suppliers-row').filter({ hasText: 'Beirut Dry Goods' })).toContainText('01 234 567');
});

test('a spreadsheet import: a problem blocks it, a changed file must be checked again, applying is one step, and the same file again changes nothing', async ({
  page,
}) => {
  await open(page, 'Import');
  const header = 'name,barcode,price,cost,currency,category,brand,unit,supplier,stock_alert,receipt_name';
  const good = `${header}\nHalva Block,6100010,3.25,2,USD,Sweets,,,,,`;
  const withBad = `${good}\nBad Row,6100011,abc,1,USD,,,,,,`;
  const csv = page.getByLabel('CSV text');

  await csv.fill(withBad);
  await page.getByRole('button', { name: 'Check the file' }).click();
  const result = page.getByTestId('import-result');
  await expect(result).toContainText('2 with a problem'); // the bad price, and a category that does not exist yet
  await expect(page.getByRole('button', { name: 'Apply to the whole chain' })).toBeDisabled();

  await page.getByLabel(/Create categories, brands and suppliers/).check();
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(result).toContainText('1 with a problem'); // only the bad price is left
  await expect(result).toContainText('category "Sweets"'); // and it says what would be created
  await expect(page.getByRole('button', { name: 'Apply to the whole chain' })).toBeDisabled();

  await csv.fill(good); // the file changed: the check no longer counts
  await expect(page.getByText('changed since it was checked')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply to the whole chain' })).toBeDisabled();
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(result).toContainText('1 new');
  await expect(result).toContainText('0 with a problem');
  await expect(page.getByTestId('product-row')).toHaveCount(0); // nothing was written by checking

  page.once('dialog', (d) => {
    expect(d.message()).toContain('1 product');
    void d.accept();
  });
  await page.getByRole('button', { name: 'Apply to the whole chain' }).click();
  await expect(page.getByTestId('import-done')).toContainText('1 new');

  await page.getByRole('button', { name: 'Check the file' }).click(); // the same file again
  await expect(result).toContainText('0 new');
  await expect(result).toContainText('1 unchanged');
  await expect(page.getByRole('button', { name: 'Apply to the whole chain' })).toBeDisabled();

  await page.getByRole('tab', { name: 'Products' }).click();
  await expect(row(page, 'Halva Block')).toContainText('$3.25');
  await expect(row(page, 'Halva Block')).toContainText('Sweets');
});

test('a viewer reads the catalog and is offered no way to change it, or to import', async ({ page, browser }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  expect(
    (await api.post('/users', { username: 'viewer.cat', name: 'Cat Viewer', role: 'viewer', password: 'Temporary-Pass-123' })).status(),
  ).toBe(201);

  const other = await browser.newContext();
  const vp = await other.newPage();
  await signIn(vp, 'viewer.cat', 'Temporary-Pass-123');
  await vp.getByLabel('The password you were given').fill('Temporary-Pass-123');
  await vp.getByLabel(/^New password \(at least/).fill('Cat-Own-Password-2026');
  await vp.getByLabel('New password again').fill('Cat-Own-Password-2026');
  await vp.getByRole('button', { name: 'Save password' }).click();
  await vp.getByRole('link', { name: 'Catalog', exact: true }).click();
  await expect(vp.getByTestId('product-row').first()).toBeVisible();
  await expect(vp.getByRole('button', { name: 'New product' })).toHaveCount(0);
  await expect(vp.getByRole('tab', { name: 'Import' })).toHaveCount(0);

  await vp.getByTestId('product-row').filter({ hasText: 'Tahini Jar 400g' }).getByRole('button', { name: /^Open/ }).click();
  await expect(vp.getByLabel('Name', { exact: true })).toBeDisabled();
  await expect(vp.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  await expect(vp.getByRole('button', { name: 'Retire the product' })).toHaveCount(0);
  await expect(vp.getByRole('button', { name: 'Set price' })).toHaveCount(0);

  await vp.getByRole('button', { name: /All products/ }).click();
  await vp.getByRole('tab', { name: 'Lists' }).click();
  await expect(vp.getByRole('region', { name: 'Categories' })).toContainText('Pantry');
  await expect(vp.getByRole('button', { name: /^Change / })).toHaveCount(0);
  await expect(vp.getByRole('button', { name: /^Add (category|brand|unit|supplier)$/ })).toHaveCount(0);
  await other.close();
});

test('the catalog in Arabic: the products, a product page with its price at each shop, the lists and the import', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'العربية' }).click();
  await page.getByRole('navigation', { name: 'القائمة الرئيسية' }).getByRole('link', { name: 'الكتالوج', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'الكتالوج', level: 1 })).toBeVisible();
  for (const tab of ['المنتجات', 'القوائم', 'الاستيراد']) await expect(page.getByRole('tab', { name: tab })).toBeVisible();
  await expect(row(page, 'Tahini Jar 400g')).toContainText('$4.50'); // the amount still reads left to right

  await page.getByLabel('ابحث عن منتج (الاسم أو الباركود)').fill('tahini');
  await expect(page.getByTestId('product-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'فتح Tahini Jar 400g' }).click();
  await expect(page.getByRole('heading', { name: 'Tahini Jar 400g', level: 1 })).toBeVisible();
  await expect(page.getByRole('form', { name: 'تفاصيل المنتج' })).toBeVisible();
  await page.getByLabel(/^سعر البيع/).fill('5,5');
  await page.getByRole('button', { name: 'حفظ التغييرات' }).click();
  await expect(page.getByRole('alert')).toContainText('السعر مبلغ مثل 5.50.'); // the form's own sentence, in Arabic

  const shop = page.getByTestId('branch-price-row').filter({ hasText: 'Catalog Shop' });
  await expect(page.getByRole('region', { name: 'أسعار الفروع' })).toBeVisible();
  await expect(shop).toContainText('سعر المنتج');
  await page.getByLabel('السعر الخاص في Catalog Shop').fill('4.00');
  await page.getByRole('button', { name: 'تحديد السعر' }).click();
  await expect(shop).toContainText('سعر خاص');
  await page.getByRole('button', { name: 'استعمال سعر المنتج في Catalog Shop' }).click();
  await expect(shop).toContainText('سعر المنتج');

  await page.getByRole('button', { name: /كل المنتجات/ }).click();
  await page.getByRole('tab', { name: 'القوائم' }).click();
  const categories = page.getByRole('region', { name: 'التصنيفات' });
  await expect(categories).toContainText('Pantry');
  await categories.getByLabel('تصنيف جديد').fill('Dairy');
  await categories.getByRole('button', { name: 'إضافة تصنيف' }).click();
  await expect(categories.getByTestId('categories-row').filter({ hasText: 'Dairy' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'الوحدات' }).getByTestId('units-row').filter({ hasText: 'Jar' })).toContainText(
    'يُباع كاملاً',
  );

  await page.getByRole('tab', { name: 'الاستيراد' }).click();
  const header = 'name,barcode,price,cost,currency,category,brand,unit,supplier,stock_alert,receipt_name';
  await page.getByLabel('نص CSV').fill(`${header}\nLabneh Tub,6100020,2,1,USD,Pantry,,,,,`);
  await page.getByRole('button', { name: 'فحص الملف' }).click();
  await expect(page.getByTestId('import-result')).toContainText('1 جديد');
  await expect(page.getByTestId('import-result')).toContainText('منتج جديد');
  page.once('dialog', (d) => {
    expect(d.message()).toContain('سيتغيّر منتج واحد');
    void d.accept();
  });
  await page.getByRole('button', { name: 'تطبيق على السلسلة كلها' }).click();
  await expect(page.getByTestId('import-done')).toContainText('تم: 1 جديد');
});
