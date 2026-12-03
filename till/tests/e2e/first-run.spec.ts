import { test, expect, type Page } from '@playwright/test';

// First run of a new branch server (docs/23-first-run.md). This test server already has accounts and a shop we must not change, so what a FRESH server says
// and what the steps write are answered here by the test; the admin's sign-in is the real one (the seeded admin). The whole page against a really fresh
// server is `npm run test:first-run`.
const state = (page: Page, body: { needsSetup: boolean; fromThisPc: boolean }) =>
  page.route('**/api/v1/setup/state', (route) => route.fulfill({ json: body }));

const network = {
  port: 3000,
  listening: '0.0.0.0',
  answersOtherPcs: true,
  https: false,
  allowedHosts: ['192.168.1.10'],
  addresses: [
    { address: '192.168.1.10', url: 'http://192.168.1.10:3000', allowed: true },
    { address: '10.0.0.5', url: 'http://10.0.0.5:3000', allowed: false },
  ],
};

/** The steps write to the shop's settings and the exchange rate: answered here, so the shared test server is left as it was. */
async function mockWrites(page: Page, calls: { settings: unknown[]; rate: unknown[]; admin: unknown[] }) {
  await page.route('**/api/v1/setup/admin', (route) => {
    calls.admin.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { id: 99, username: 'admin', name: 'Test Owner', role: 'admin' } });
  });
  await page.route('**/api/v1/settings', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    calls.settings.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.route('**/api/v1/exchange-rates', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    calls.rate.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: {} });
  });
}

async function makeAdmin(page: Page) {
  await page.getByTestId('first-run-fullname').fill('Test Owner');
  await page.getByTestId('first-run-username').fill('admin');
  await page.getByTestId('first-run-password').fill('test-admin-pass'); // the seeded admin's real password, so the sign-in that follows works
  await page.getByTestId('first-run-password2').fill('test-admin-pass');
  await page.getByTestId('first-run-make-admin').click();
}

test.describe('first run of a new server (US-first-run)', () => {
  test('the sign-in page of a fresh server goes to the first-run page on the server PC, and only points there anywhere else', async ({
    page,
  }) => {
    await state(page, { needsSetup: true, fromThisPc: true });
    await page.goto('/login');
    await expect(page.getByTestId('first-run-admin')).toBeVisible();
    await expect(page).toHaveURL(/\/first-run$/);

    const other = await page.context().newPage();
    await state(other, { needsSetup: true, fromThisPc: false });
    await other.goto('/login');
    await expect(other.getByTestId('needs-setup')).toContainText('no accounts yet');
    await other.goto('/first-run');
    await expect(other.getByTestId('first-run-elsewhere')).toContainText('server PC itself');
    await expect(other.getByTestId('first-run-admin')).toHaveCount(0); // no form to fill in somewhere the server would refuse it
  });

  test('a server that already has accounts sends the first-run page back to the sign-in', async ({ page }) => {
    await state(page, { needsSetup: false, fromThisPc: true });
    await page.goto('/first-run');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId('needs-setup')).toHaveCount(0);
  });

  test('step 1: the admin needs a name, a long enough password typed twice; the server’s refusal is shown', async ({ page }) => {
    await state(page, { needsSetup: true, fromThisPc: true });
    const calls = { settings: [], rate: [], admin: [] };
    await mockWrites(page, calls);
    await page.goto('/first-run');
    await expect(page.getByTestId('first-run-step')).toContainText('Step 1 of 4');

    await page.getByTestId('first-run-make-admin').click();
    await expect(page.getByRole('alert')).toContainText('Type your name');
    await page.getByTestId('first-run-fullname').fill('Test Owner');
    await page.getByTestId('first-run-password').fill('short');
    await page.getByTestId('first-run-make-admin').click();
    await expect(page.getByRole('alert')).toContainText('at least 10 characters');
    await page.getByTestId('first-run-password').fill('a-long-first-password');
    await page.getByTestId('first-run-password2').fill('a-different-password');
    await page.getByTestId('first-run-make-admin').click();
    await expect(page.getByRole('alert')).toContainText('not the same');
    expect(calls.admin).toEqual([]); // nothing was sent while the form was wrong

    // the server says no (someone made an admin a moment ago): its own words are shown
    await page.unroute('**/api/v1/setup/admin');
    await page.route('**/api/v1/setup/admin', (route) =>
      route.fulfill({ status: 409, json: { code: 'ALREADY_SET_UP', detail: 'This server already has accounts. Sign in instead.' } }),
    );
    await page.getByTestId('first-run-password2').fill('a-long-first-password');
    await page.getByTestId('first-run-make-admin').click();
    await expect(page.getByRole('alert')).toContainText('already has accounts');
    await expect(page.getByTestId('first-run-step')).toContainText('Step 1 of 4');
  });

  test('the whole flow for a shop on its own: admin, shop, no chain, the rate, ready', async ({ page }) => {
    await state(page, { needsSetup: true, fromThisPc: true });
    const calls: { settings: Record<string, unknown>[]; rate: Record<string, unknown>[]; admin: Record<string, unknown>[] } = {
      settings: [],
      rate: [],
      admin: [],
    };
    await mockWrites(page, calls);
    await page.route('**/api/v1/setup/network', (route) => route.fulfill({ json: network }));
    await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: { linked: false, branch: null, state: 'unlinked' } }));
    await page.route('**/api/v1/sync/request', (route) => route.fulfill({ json: { state: 'none' } }));
    await page.goto('/first-run');

    await makeAdmin(page);
    expect(calls.admin).toEqual([{ username: 'admin', name: 'Test Owner', password: 'test-admin-pass' }]);

    // step 2: the shop. The name is required.
    await expect(page.getByTestId('first-run-step')).toContainText('Step 2 of 4');
    await page.getByTestId('first-run-shop-next').click();
    await expect(page.getByRole('alert')).toContainText('name of the shop');
    await page.getByTestId('first-run-shop-name').fill('Market Hamra');
    await page.getByTestId('first-run-address').fill('Hamra street, Beirut');
    await page.getByTestId('first-run-width').selectOption('32');
    await page.getByTestId('first-run-shop-next').click();
    expect(calls.settings).toEqual([{ name: 'Market Hamra', address: 'Hamra street, Beirut', phone: null, receiptWidth: 32 }]);

    // step 3: alone, with today's rate (whole pounds only)
    await expect(page.getByTestId('first-run-step')).toContainText('Step 3 of 4');
    await page.getByTestId('first-run-alone').click();
    await page.getByTestId('first-run-rate-input').fill('89,500.5');
    await page.getByTestId('first-run-rate-save').click();
    await expect(page.getByRole('alert')).toContainText('whole Lebanese pounds');
    expect(calls.rate).toEqual([]);
    await page.getByTestId('first-run-rate-input').fill('89,500');
    await page.getByTestId('first-run-rate-save').click();
    expect(calls.rate).toEqual([{ rateLbpPerUsd: 89500 }]);

    // step 4: ready. The addresses for the other PCs, and what to do next.
    await expect(page.getByTestId('first-run-step')).toContainText('Step 4 of 4');
    await expect(page.getByTestId('first-run-chain-state')).toContainText('works on its own');
    const rows = page.getByTestId('first-run-address-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('http://192.168.1.10:3000');
    await expect(rows.first()).toContainText('allowed');
    await expect(rows.nth(1)).toContainText('add 10.0.0.5 to ALLOWED_HOSTS');
    await expect(page.getByTestId('first-run-tills')).toHaveAttribute('href', '/settings/tills');
    await page.getByTestId('first-run-finish').click();
    await expect(page.getByTestId('checkout').or(page.getByRole('button', { name: 'Open register' }))).toBeVisible();
  });

  test('a shop that joins a chain: the join wizard is step 3, and it can go on while HQ decides', async ({ page }) => {
    await state(page, { needsSetup: true, fromThisPc: true });
    const calls = { settings: [], rate: [], admin: [] };
    await mockWrites(page, calls);
    let asked = false;
    const pending = {
      state: 'pending',
      hqUrl: 'https://hq.example.com',
      name: 'Market Hamra',
      kind: 'sale',
      codeWanted: null,
      note: null,
      requestedAt: '2026-12-03T08:00:00.000Z',
      checkedAt: null,
      declineReason: null,
      error: null,
    };
    await page.route('**/api/v1/sync/request', (route) => {
      if (route.request().method() === 'POST') {
        asked = true;
        return route.fulfill({ status: 201, json: pending });
      }
      return route.fulfill({ json: asked ? pending : { state: 'none' } });
    });
    await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: { linked: false, branch: null, state: 'unlinked' } }));
    await page.route('**/api/v1/setup/network', (route) =>
      route.fulfill({ json: { ...network, listening: '127.0.0.1', answersOtherPcs: false, addresses: [network.addresses[0]!] } }),
    );
    await page.goto('/first-run');
    await makeAdmin(page);
    await page.getByTestId('first-run-shop-name').fill('Market Hamra');
    await page.getByTestId('first-run-shop-next').click();

    await page.getByTestId('first-run-chain').click();
    await page.getByTestId('join-url').fill('https://hq.example.com');
    await page.getByTestId('join-name').fill('Market Hamra');
    await page.getByTestId('join-send').click();
    await expect(page.getByTestId('join-waiting')).toContainText('Waiting for HQ to accept');
    expect(calls.rate).toEqual([]); // a chain's rate comes from HQ: this page never asks for one

    await page.getByTestId('first-run-continue').click();
    await expect(page.getByTestId('first-run-step')).toContainText('Step 4 of 4');
    await expect(page.getByTestId('first-run-chain-state')).toContainText('Waiting for HQ to accept');
    // the server answers only its own PC: the page says so plainly instead of showing an address that would not work
    await expect(page.getByTestId('first-run-network')).toContainText('answers only this PC');
    await expect(page.getByTestId('first-run-network')).toContainText('192.168.1.10');
    await expect(page.getByTestId('first-run-ready')).toContainText('possible once HQ accepts');
  });

  test('a signed-in admin who reloads half-way carries on at step 2', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('test-admin-pass');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('checkout').or(page.getByRole('button', { name: 'Open register' }))).toBeVisible();
    await state(page, { needsSetup: false, fromThisPc: true }); // the admin already exists
    await page.goto('/first-run');
    await expect(page.getByTestId('first-run-shop')).toBeVisible();
    await expect(page.getByTestId('first-run-step')).toContainText('Step 2 of 4');
  });
});
