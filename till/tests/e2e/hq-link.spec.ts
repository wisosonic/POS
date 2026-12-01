import { test, expect, type Page } from '@playwright/test';

// Settings → HQ link (docs/12, docs/18): the admin connects this branch to HQ with HQ's address and a one-time code, sees how the link is doing, and can
// compare, resend or disconnect. A real connection is tested in `cloud-hq/tests/system` and the sandbox chain; here the browser is checked: what the page asks
// for, what it says when HQ cannot be reached, and what a connected branch looks like (the branch server's status answer is changed on the way).
async function adminAt(page: Page, path: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('test-admin-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const open = page.getByRole('button', { name: 'Open register' });
  await expect(open.or(page.getByTestId('checkout'))).toBeVisible();
  if (await open.isVisible()) {
    await page.getByLabel('Cash LBP').fill('1000000');
    await open.click();
    await expect(page.getByTestId('checkout')).toBeVisible();
  }
  await page.goto(path);
}

const linked = {
  linked: true,
  hqUrl: 'https://hq.example.com',
  branch: { code: 'VER', name: 'Verdun' },
  connectedAt: '2026-11-01T08:00:00.000Z',
  state: 'online',
  since: '2026-11-01T08:00:00.000Z',
  lastOkAt: '2026-12-01T09:00:00.000Z',
  lastError: null,
  control: { at: '2026-12-01T09:00:00.000Z', outcome: { sent: 3, mismatched: 0, days: [] } },
  progress: { capturing: true, pending: 4, snapshot: { tables: [], done: true }, lastPushAt: '2026-12-01T09:00:00.000Z' },
};

test.describe('Settings → HQ link (US-HQ-link)', () => {
  test('not connected: it asks for HQ’s address and the code, and a refusal is shown in the server’s own words', async ({ page }) => {
    await adminAt(page, '/settings/hq');
    await expect(page.getByRole('heading', { name: 'HQ link' })).toBeVisible();
    await expect(page.getByTestId('hq-connect')).toContainText('not connected to HQ');

    await page.getByRole('button', { name: 'Connect to HQ' }).click();
    await expect(page.getByRole('alert')).toContainText('address');

    // This test branch has products of its own, and a branch takes its catalog from HQ: the server says so before it spends the code.
    await page.getByLabel('HQ address').fill('http://127.0.0.1:9');
    await page.getByLabel('One-time code').fill('ABCD-EFGH-JKLM');
    await page.getByRole('button', { name: 'Connect to HQ' }).click();
    await expect(page.getByRole('alert')).toContainText('already has products');
    await expect(page.getByTestId('hq-connect')).toBeVisible(); // still not connected
  });

  test('connected: shows the branch, the state and what is waiting; can compare, and disconnecting asks first', async ({ page }) => {
    let disconnected = false;
    await page.route('**/api/v1/sync/status', (route) =>
      route.fulfill({
        json: disconnected
          ? { ...linked, linked: false, hqUrl: null, branch: null, connectedAt: null, state: 'unlinked', control: null }
          : linked,
      }),
    );
    await page.route('**/api/v1/sync/verify', (route) =>
      route.fulfill({ json: { pending: 0, snapshotDone: true, inSync: true, tables: [{ table: 'sales', match: true }] } }),
    );
    await page.route('**/api/v1/sync/disconnect', (route) => {
      disconnected = true;
      return route.fulfill({ json: { ...linked, linked: false, state: 'unlinked' } });
    });

    await adminAt(page, '/settings/hq');
    await expect(page.getByTestId('hq-state')).toContainText('Connected, and in step with HQ');
    await expect(page.getByText('Verdun (VER)')).toBeVisible();
    await expect(page.getByText('https://hq.example.com')).toBeVisible();
    await expect(page.getByText('4 change(s) are waiting to be sent.')).toBeVisible();
    await expect(page.getByText('HQ holds exactly what this branch holds.')).toBeVisible(); // the daily check

    await page.getByRole('button', { name: 'Compare with HQ' }).click();
    await expect(page.getByTestId('hq-verify')).toContainText('exactly what this branch holds');

    page.once('dialog', (d) => void d.dismiss()); // "no" changes nothing
    await page.getByRole('button', { name: 'Disconnect from HQ' }).click();
    await expect(page.getByTestId('hq-state')).toBeVisible();
    expect(disconnected).toBe(false);

    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Disconnect from HQ' }).click();
    await expect(page.getByTestId('hq-connect')).toBeVisible();
  });

  test('a branch connected to HQ is told the rate is set at HQ and is not offered the form', async ({ page }) => {
    await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: linked }));
    await adminAt(page, '/settings/rate');
    await expect(page.getByTestId('hq-owns-rate')).toContainText('set at HQ');
    await expect(page.getByRole('button', { name: 'Set the rate' })).toBeHidden();
    await expect(page.getByTestId('current-rate')).toBeVisible(); // the rate it is using is still shown
  });

  test('a manager is not given the HQ link: the page sends them back', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Username').fill('manager');
    await page.getByLabel('Password').fill('test-manager-pass');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('checkout').or(page.getByRole('button', { name: 'Open register' }))).toBeVisible();
    await page.goto('/settings/hq');
    await expect(page).toHaveURL(/\/settings\/appearance$/); // sent back: the admin's page
  });
});
