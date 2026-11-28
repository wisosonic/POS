import { type Page } from '@playwright/test';
import { ADMIN, apiAs, expect, signIn, test } from './helpers';

// The Customers page of the HQ screen in a real browser (docs/18, docs/15 §7): one person is one phone number across shops, what they owe is added up, and
// a customer with no phone is counted but not listed. The customers come the way they do in real life: two shops enrol with their one-time codes and send
// their customers to HQ as facts. Self-contained.
test.describe.configure({ mode: 'serial' });

type Customer = { id: number; name: string; phone: string | null; balance: number; walkIn?: boolean };
const fact = (c: Customer) => ({
  tbl: 'customers',
  pk: c.id,
  op: 'u',
  row: {
    id: c.id,
    name: c.name,
    phone: c.phone,
    address: null,
    email: null,
    balance_lbp: c.balance,
    is_walk_in: c.walkIn ? 1 : 0,
    legacy_id: null,
    created_at: '2026-11-01T09:00:00.000Z',
    deleted_at: null,
  },
});

/** A shop that enrols with its one-time code and sends its customers, like a branch server does. */
async function shopSends(page: Page, code: string, name: string, customers: Customer[]) {
  const api = await apiAs(page);
  const made = await api.post('/branches', { code, name, kind: 'sale' });
  expect(made.status()).toBe(201);
  const enrolCode = ((await made.json()) as { enrolCode: string }).enrolCode;
  const enrol = await page.request.post('/api/v1/sync/enrol', { data: { code: enrolCode } });
  expect(enrol.status()).toBe(200);
  const token = ((await enrol.json()) as { token: string }).token;
  const sent = await page.request.post('/api/v1/sync/facts', { headers: { 'X-Branch-Token': token }, data: { rows: customers.map(fact) } });
  expect(sent.status()).toBe(200);
}

const open = async (page: Page) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Customers', level: 1 })).toBeVisible();
};
const row = (page: Page, name: string) => page.getByTestId('customer-row').filter({ hasText: name });

test('set-up: two shops send their customers, one person at both', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  await shopSends(page, 'CEA', 'Customers East', [
    { id: 1, name: 'Walk-In', phone: null, balance: 0, walkIn: true },
    { id: 2, name: 'Lina Haddad', phone: '03 123 456', balance: 50000 },
    { id: 3, name: 'Omar Saade', phone: '70 111 222', balance: 0 },
    { id: 4, name: 'Nadia No Phone', phone: null, balance: 20000 },
  ]);
  await shopSends(page, 'CEB', 'Customers West', [{ id: 2, name: 'Lina H.', phone: '+961 3 123 456', balance: 30000 }]);
});

test('one person across two shops: found by a phone written any way, owing added up, a customer with no phone counted but not listed', async ({
  page,
}) => {
  await open(page);
  await expect(page.getByTestId('customer-row')).toHaveCount(2); // Lina (two shops) and Omar; not the walk-in, not the one with no phone
  const lina = row(page, 'Lina Haddad');
  await expect(lina).toContainText('+961 3 123 456');
  await expect(lina).toContainText('2 shops');
  await expect(lina).toContainText('Customers East: 50,000 L.L.');
  await expect(lina).toContainText('Customers West: 30,000 L.L.');
  await expect(lina).toContainText('written as Lina H.'); // the other shop spells the name differently
  await expect(lina).toContainText('80,000 L.L.'); // owed in all
  await expect(row(page, 'Omar Saade')).toContainText('+961 70 111 222');
  await expect(page.getByTestId('customers-total')).toContainText('2 people, owing 80,000 L.L. in all');
  await expect(page.getByTestId('without-phone')).toContainText('1 customer has no phone number');
  await expect(page.getByText('Nadia No Phone')).toHaveCount(0);
});

test('searching by name, by a phone number written another way, and only people who owe money', async ({ page }) => {
  await open(page);
  await page.getByLabel('Find a customer (name or phone number)').fill('omar');
  await expect(page.getByTestId('customer-row')).toHaveCount(1);
  await expect(row(page, 'Omar Saade')).toBeVisible();

  await page.getByLabel('Find a customer (name or phone number)').fill('00961 3 123 456'); // the same number as Lina's, written differently
  await expect(page.getByTestId('customer-row')).toHaveCount(1);
  await expect(row(page, 'Lina Haddad')).toBeVisible();

  await page.getByLabel('Find a customer (name or phone number)').fill('nobody by this name');
  await expect(page.getByText('No customer matches.')).toBeVisible();

  await page.getByLabel('Find a customer (name or phone number)').fill('');
  await page.getByLabel('Only people who owe money').check();
  await expect(page.getByTestId('customer-row')).toHaveCount(1); // Omar owes nothing
  await expect(row(page, 'Lina Haddad')).toBeVisible();
});

test('a viewer reads the customers, and the page offers nothing to change', async ({ page, browser }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  expect(
    (await api.post('/users', { username: 'viewer.cust', name: 'Cust Viewer', role: 'viewer', password: 'Temporary-Pass-123' })).status(),
  ).toBe(201);
  const other = await browser.newContext();
  const vp = await other.newPage();
  await signIn(vp, 'viewer.cust', 'Temporary-Pass-123');
  await vp.getByLabel('The password you were given').fill('Temporary-Pass-123');
  await vp.getByLabel(/^New password \(at least/).fill('Cust-Own-Password-2026');
  await vp.getByLabel('New password again').fill('Cust-Own-Password-2026');
  await vp.getByRole('button', { name: 'Save password' }).click();
  await vp.getByRole('link', { name: 'Customers', exact: true }).click();
  await expect(vp.getByTestId('customer-row').first()).toBeVisible();
  await expect(vp.getByRole('main').getByRole('button')).toHaveCount(0); // read only: not one button on the page
  await other.close();
});

test('the customers page in Arabic: one person across shops, phone numbers and amounts reading left to right', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'العربية' }).click();
  await page.getByRole('navigation', { name: 'القائمة الرئيسية' }).getByRole('link', { name: 'العملاء', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'العملاء', level: 1 })).toBeVisible();
  const lina = page.getByTestId('customer-row').filter({ hasText: 'Lina Haddad' });
  await expect(lina).toContainText('+961 3 123 456');
  await expect(lina).toContainText('2 متاجر');
  await expect(lina).toContainText('(مكتوب باسم Lina H.)');
  await expect(lina).toContainText('80,000 L.L.');
  await expect(page.getByTestId('customers-total')).toContainText('2 أشخاص');
  await expect(page.getByTestId('without-phone')).toContainText('عميل واحد بلا رقم هاتف');
  await page.getByLabel('ابحث عن عميل (الاسم أو رقم الهاتف)').fill('nobody by this name');
  await expect(page.getByText('لا عميل مطابق.')).toBeVisible();
});
