import type { Page } from '@playwright/test';
import { ADMIN, expect, signIn, test } from './helpers';

// First run of a new HQ (docs/23-first-run.md §7). This test HQ already has its owner and a rate, so what a FRESH HQ says and what the steps write are answered
// here by the test; the owner's sign-in is the real one (the existing admin). The whole page against a really fresh HQ is `npm run test:first-run-hq`.
const state = (page: Page, body: { needsSetup: boolean; fromThisMachine: boolean }) =>
  page.route('**/api/v1/setup/state', (route) => route.fulfill({ json: body }));

async function mockWrites(page: Page, calls: { admin: unknown[]; rate: unknown[] }) {
  await page.route('**/api/v1/setup/admin', (route) => {
    calls.admin.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { id: 99, username: ADMIN.name, name: 'The Owner', role: 'admin' } });
  });
  await page.route('**/api/v1/exchange-rates', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    calls.rate.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: { id: 1, rateLbpPerUsd: 90000, effectiveFrom: '2026-12-03T00:00:00.000Z', createdAt: '2026-12-03T00:00:00.000Z' },
    });
  });
}

async function makeOwner(page: Page) {
  await page.getByTestId('first-run-fullname').fill('The Owner');
  await page.getByTestId('first-run-username').fill(ADMIN.name);
  await page.getByTestId('first-run-password').fill(ADMIN.password); // the existing admin's real password, so the sign-in that follows works
  await page.getByTestId('first-run-password2').fill(ADMIN.password);
  await page.getByTestId('first-run-make-owner').click();
}

test.describe('first run of a new HQ (US-HQ-setup)', () => {
  test('the sign-in page of a fresh HQ goes to the first-run page on the HQ machine, and only points there anywhere else', async ({
    page,
    context,
  }) => {
    await state(page, { needsSetup: true, fromThisMachine: true });
    await page.goto('/');
    await expect(page.getByTestId('first-run-owner')).toBeVisible();
    await expect(page).toHaveURL(/\/first-run$/);

    const other = await context.newPage();
    await state(other, { needsSetup: true, fromThisMachine: false });
    await other.goto('/');
    await expect(other.getByTestId('needs-setup')).toContainText('no accounts yet');
    await other.goto('/first-run');
    await expect(other.getByTestId('first-run-elsewhere')).toContainText('HQ machine itself');
    await expect(other.getByTestId('first-run-elsewhere')).toContainText('never through the public address');
    await expect(other.getByTestId('first-run-owner')).toHaveCount(0); // no form where HQ would refuse it
  });

  test('an HQ that already has accounts sends the first-run page back to the sign-in', async ({ page }) => {
    await state(page, { needsSetup: false, fromThisMachine: true });
    await page.goto('/first-run');
    await expect(page.getByRole('heading', { name: 'HQ sign in' })).toBeVisible();
    await expect(page.getByTestId('needs-setup')).toHaveCount(0);
  });

  test('step 1: a name, a password of at least 12 characters typed twice; HQ’s refusal is shown in its own words', async ({ page }) => {
    await state(page, { needsSetup: true, fromThisMachine: true });
    const calls = { admin: [], rate: [] };
    await mockWrites(page, calls);
    await page.goto('/first-run');
    await expect(page.getByTestId('first-run-step')).toContainText('Step 1 of 3');

    await page.getByTestId('first-run-make-owner').click();
    await expect(page.getByRole('alert')).toContainText('Type your name');
    await page.getByTestId('first-run-fullname').fill('The Owner');
    await page.getByTestId('first-run-password').fill('only-eleven');
    await page.getByTestId('first-run-make-owner').click();
    await expect(page.getByRole('alert')).toContainText('at least 12 characters');
    await page.getByTestId('first-run-password').fill('a-long-first-password-1');
    await page.getByTestId('first-run-password2').fill('a-different-password-1');
    await page.getByTestId('first-run-make-owner').click();
    await expect(page.getByRole('alert')).toContainText('not the same');
    expect(calls.admin).toEqual([]); // nothing was sent while the form was wrong

    await page.unroute('**/api/v1/setup/admin');
    await page.route('**/api/v1/setup/admin', (route) =>
      route.fulfill({ status: 409, json: { code: 'ALREADY_SET_UP', detail: 'This HQ already has accounts. Sign in instead.' } }),
    );
    await page.getByTestId('first-run-password2').fill('a-long-first-password-1');
    await page.getByTestId('first-run-make-owner').click();
    await expect(page.getByRole('alert')).toContainText('already has accounts');
    await expect(page.getByTestId('first-run-step')).toContainText('Step 1 of 3');
  });

  test('the whole flow: the owner, the rate (whole lira), and a ready page that says plainly that HQ is not making backups', async ({
    page,
  }) => {
    await state(page, { needsSetup: true, fromThisMachine: true });
    const calls: { admin: Record<string, unknown>[]; rate: Record<string, unknown>[] } = { admin: [], rate: [] };
    await mockWrites(page, calls);
    await page.goto('/first-run');

    await makeOwner(page);
    expect(calls.admin).toEqual([{ username: ADMIN.name, name: 'The Owner', password: ADMIN.password }]);

    await expect(page.getByTestId('first-run-step')).toContainText('Step 2 of 3');
    await page.getByTestId('first-run-rate-input').fill('90,000.5');
    await page.getByTestId('first-run-rate-save').click();
    await expect(page.getByRole('alert')).toContainText('whole numbers');
    expect(calls.rate).toEqual([]);
    await page.getByTestId('first-run-rate-input').fill('90,000');
    await page.getByTestId('first-run-rate-save').click();
    expect(calls.rate).toEqual([{ rateLbpPerUsd: 90000 }]);

    await expect(page.getByTestId('first-run-step')).toContainText('Step 3 of 3');
    await expect(page.getByTestId('first-run-backups')).toContainText('not making backups'); // this HQ really has none: the real answer
    await expect(page.getByTestId('first-run-branches')).toHaveAttribute('href', '/branches');
    await page.getByTestId('first-run-finish').click();
    await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  });

  test('the rate can be left for later, and the ready page still comes', async ({ page }) => {
    await state(page, { needsSetup: true, fromThisMachine: true });
    const calls = { admin: [], rate: [] };
    await mockWrites(page, calls);
    await page.goto('/first-run');
    await makeOwner(page);
    await page.getByTestId('first-run-rate-later').click();
    await expect(page.getByTestId('first-run-ready')).toBeVisible();
    expect(calls.rate).toEqual([]);
  });

  test('a signed-in admin who reloads half-way carries on at step 2', async ({ page }) => {
    await signIn(page, ADMIN.name, ADMIN.password);
    await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
    await state(page, { needsSetup: false, fromThisMachine: true }); // the owner already exists
    await page.goto('/first-run');
    await expect(page.getByTestId('first-run-rate')).toBeVisible();
    await expect(page.getByTestId('first-run-step')).toContainText('Step 2 of 3');
  });
});
