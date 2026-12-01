import { ADMIN, apiAs, expect, signIn, test } from './helpers';

// The Online shop page of the HQ screen in a real browser (docs/22, docs/18): the link code is shown once, a delivery area is added, changed and turned
// off, and the page reads in Arabic (a viewer's view of it is checked in screen.spec.ts). Orders and the shop itself are proved with real servers by `npm run test:market-chain`.
// Self-contained: it makes its own shop through the API. The named shop is the only sale branch this spec adds.
test.describe.configure({ mode: 'serial' });

test('set-up: a shop that can serve an area', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  expect((await api.post('/branches', { code: 'ONL', name: 'Online Shop Branch', kind: 'sale' })).status()).toBe(201);
});

test('an admin makes a link code that is shown once, and unlinks nothing that was never linked', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await page.getByRole('link', { name: 'Online shop' }).click();
  await expect(page.getByRole('heading', { name: 'Online shop', level: 1 })).toBeVisible();
  await expect(page.getByTestId('market-link-state')).toContainText('Not linked');
  await expect(page.getByRole('button', { name: 'Unlink the online shop' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Make a link code' }).click();
  const code = page.getByTestId('market-code');
  await expect(code).toBeVisible();
  expect(((await code.locator('strong.code').innerText()) ?? '').trim().length).toBeGreaterThanOrEqual(8);
  await expect(page.getByTestId('market-link-state')).toContainText('Waiting for the online shop program');
  // the code lives only on this page: it is gone after leaving it
  await page.getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('link', { name: 'Online shop' }).click();
  await expect(page.getByTestId('market-code')).toHaveCount(0);
});

test('delivery areas are added, refused when wrong, changed and turned off', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await page.getByRole('link', { name: 'Online shop' }).click();
  await expect(page.getByText('No area yet')).toBeVisible();

  await page.getByRole('button', { name: 'Add the area' }).click();
  await expect(page.getByRole('alert')).toContainText('Give the area a name');
  await page.getByLabel('Area name').fill('Hamra');
  await page.getByRole('button', { name: 'Add the area' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose the shop');
  await page.getByLabel('Shop that delivers').selectOption({ label: 'Online Shop Branch' });
  await page.getByLabel('Delivery fee (L.L.)').fill('50.5');
  await page.getByRole('button', { name: 'Add the area' }).click();
  await expect(page.getByRole('alert')).toContainText('whole lira');

  await page.getByLabel('Delivery fee (L.L.)').fill('50,000');
  await page.getByLabel('Smallest order (L.L.)').fill('200,000');
  await page.getByRole('button', { name: 'Add the area' }).click();
  const row = page.getByTestId('zone-row').filter({ hasText: 'Hamra' });
  await expect(row).toContainText('Online Shop Branch');
  await expect(row).toContainText('50,000 L.L.');
  await expect(row).toContainText('200,000 L.L.');

  // a second area with the same name (any capitals) is refused in HQ's words
  await page.getByLabel('Area name').fill('hamra');
  await page.getByLabel('Shop that delivers').selectOption({ label: 'Online Shop Branch' });
  await page.getByRole('button', { name: 'Add the area' }).click();
  await expect(page.getByRole('alert')).toContainText('already a zone');

  await row.getByRole('button', { name: 'Change' }).click();
  await page.getByLabel('Delivery fee (L.L.)').fill('75,000');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(row).toContainText('75,000 L.L.');

  await row.getByRole('button', { name: 'Turn off' }).click();
  await expect(row).toContainText('(off)');
  await row.getByRole('button', { name: 'Turn on' }).click();
  await expect(row).not.toContainText('(off)');
});

test('the page reads in Arabic', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await page.getByRole('button', { name: 'العربية' }).first().click();
  await page.getByRole('link', { name: 'المتجر الإلكتروني' }).click();
  await expect(page.getByRole('heading', { name: 'المتجر الإلكتروني', level: 1 })).toBeVisible();
  await expect(page.getByText('مناطق التوصيل')).toBeVisible();
  await expect(page.getByTestId('zone-row').filter({ hasText: 'Hamra' })).toContainText('L.L.'); // the amount stays left to right
});
