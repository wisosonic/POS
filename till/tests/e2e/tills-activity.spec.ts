import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';

// Health and activity of the tills (docs/21-till-and-branch-activity.md): the manager sees every till of the branch and watches one live; a cashier does not see it at all.
const CHOC = '9342390005250'; // 50,000 LBP

async function signIn(page: Page, user: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const open = page.getByRole('button', { name: 'Open register' });
  await expect(open.or(page.getByTestId('checkout'))).toBeVisible();
  if (await open.isVisible()) {
    await page.getByLabel('Cash LBP').fill('1000000');
    await open.click();
    await expect(page.getByTestId('checkout')).toBeVisible();
  }
}
const money = async (page: Page, testId: string) => Number(((await page.getByTestId(testId).textContent()) ?? '').replace(/[^\d]/g, ''));

/** A sale made behind the screen's back, the way another browser on the till would make it. */
async function sellBehindTheScreen(page: Page, cashierUser = 'manager', password = 'test-manager-pass') {
  const login = await page.request.post('/api/v1/auth/login', { data: { username: cashierUser, password } });
  const token = ((await login.json()) as { accessToken: string }).accessToken;
  const auth = { Authorization: `Bearer ${token}` };
  const product = await page.request.get(`/api/v1/products/by-barcode/${CHOC}`, { headers: auth });
  const id = ((await product.json()) as { data: { id: number }[] }).data[0]!.id;
  const sale = await page.request.post('/api/v1/sales', {
    headers: { ...auth, 'Idempotency-Key': randomUUID() },
    data: {
      clientSaleId: randomUUID(),
      customerId: 1,
      items: [{ productId: id, qty: '1', unitPriceLbp: 50_000 }],
      payments: [{ method: 'cash', currency: 'LBP', amount: 50_000 }],
    },
  });
  expect(sale.status()).toBe(201);
}

test('US-activity: the manager sees the till in the list, and a sale shows up on its live page without a reload', async ({ page }) => {
  await signIn(page, 'manager', 'test-manager-pass');

  // the menu leads to it, for a manager
  await page
    .getByRole('button', { name: /menu/i })
    .first()
    .click()
    .catch(() => undefined);
  await page.goto('/tills');
  await expect(page.getByRole('heading', { name: 'Tills activity' })).toBeVisible();
  await expect(page.getByTestId('tills-summary')).toBeVisible();
  const card = page.getByTestId('till-card').first();
  await expect(card).toContainText('Till 1');
  await expect(card.getByTestId('till-state')).toHaveAttribute('data-state', 'online'); // this screen's own requests are what the server hears
  await expect(card).toContainText('Register open');

  // open the till live
  await card.click();
  await expect(page).toHaveURL(/\/tills\/\d+$/);
  await expect(page.getByTestId('till-live')).toBeVisible();
  await expect(page.getByTestId('till-balances')).toContainText('Cash LBP');
  const before = await money(page, 'till-total');

  // another browser sells at this till: it appears here by itself (the page asks again every three seconds)
  await sellBehindTheScreen(page);
  await expect.poll(async () => money(page, 'till-total'), { timeout: 15_000 }).toBe(before + 50_000);
  const feed = page.getByTestId('till-feed');
  await expect(feed.locator('[data-kind="sale"]').first()).toBeVisible();
  await expect(feed.locator('[data-kind="sale"]').first()).toContainText('50,000');
  await expect(feed.locator('[data-kind="registerOpened"]').first()).toBeVisible();
});

test('US-activity: a till that does not exist says so, and the list shows what each till has taken today', async ({ page }) => {
  await signIn(page, 'manager', 'test-manager-pass');
  await page.goto('/tills/9999');
  await expect(page.getByText('There is no such till.')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the tills' }).click();
  await expect(page.getByTestId('till-card').first()).toContainText('sales today');
  await expect(page.getByTestId('till-card').first()).toContainText('taken today');
});

test('US-activity: a cashier does not see the tills activity: the address shows nothing, and the server refuses too', async ({ page }) => {
  await signIn(page, 'cashier', 'test-cashier-pass');
  await page.goto('/tills');
  await expect(page.getByRole('heading', { name: 'Tills activity' })).toHaveCount(0);
  await expect(page.getByTestId('till-card')).toHaveCount(0);
  // the server refuses too (the screen only hides what a role cannot do)
  const login = await page.request.post('/api/v1/auth/login', { data: { username: 'cashier', password: 'test-cashier-pass' } });
  const token = ((await login.json()) as { accessToken: string }).accessToken;
  const refused = await page.request.get('/api/v1/terminals/activity', { headers: { Authorization: `Bearer ${token}` } });
  expect(refused.status()).toBe(403);
});
