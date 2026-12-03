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
    await expect(page.getByTestId('join-form')).toBeVisible(); // the wizard is the first way in
    await page.getByRole('button', { name: 'I have a one-time code from HQ' }).click();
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
    await expect(page.getByTestId('join-form')).toBeVisible(); // not connected again: the wizard is offered
  });

  test.describe('the setup wizard: ask HQ to let this branch join', () => {
    const unlinked = { ...linked, linked: false, hqUrl: null, branch: null, connectedAt: null, state: 'unlinked', control: null };
    const pending = {
      state: 'pending',
      hqUrl: 'https://hq.example.com',
      name: 'Hamra shop',
      kind: 'sale',
      codeWanted: 'HAM',
      note: null,
      requestedAt: '2026-12-03T08:00:00.000Z',
      checkedAt: '2026-12-03T08:00:10.000Z',
      declineReason: null,
      error: null,
    };

    test('step 1 asks who you are; a missing address or name is said at once, and HQ’s refusal in the server’s words', async ({ page }) => {
      await adminAt(page, '/settings/hq');
      await expect(page.getByTestId('join-step')).toContainText('Step 1 of 3');
      await page.getByTestId('join-send').click();
      await expect(page.getByRole('alert')).toContainText('HQ’s address');
      await page.getByTestId('join-url').fill('https://hq.example.com');
      await page.getByTestId('join-send').click();
      await expect(page.getByRole('alert')).toContainText('name of this shop');

      // This test branch has products of its own, so the server refuses BEFORE asking HQ (nothing is sent, nothing is waiting).
      await page.getByTestId('join-name').fill('Hamra shop');
      await page.getByTestId('join-send').click();
      await expect(page.getByRole('alert')).toContainText('already has products');
      await expect(page.getByTestId('join-form')).toBeVisible();

      // the other way in is one click away, and back again
      await page.getByRole('button', { name: 'I have a one-time code from HQ' }).click();
      await expect(page.getByTestId('hq-connect')).toBeVisible();
      await page.getByRole('button', { name: 'Ask HQ to let this branch join instead' }).click();
      await expect(page.getByTestId('join-form')).toBeVisible();
    });

    test('step 2: waiting for HQ says tills cannot be added yet, can check now and can be cancelled', async ({ page }) => {
      let cancelled = false;
      let checks = 0;
      await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: unlinked }));
      await page.route('**/api/v1/sync/request', (route) => route.fulfill({ json: cancelled ? { state: 'none' } : pending }));
      await page.route('**/api/v1/sync/request/check', (route) => {
        checks++;
        return route.fulfill({ json: pending });
      });
      await page.route('**/api/v1/sync/request/cancel', (route) => {
        cancelled = true;
        return route.fulfill({ status: 204, body: '' });
      });
      await adminAt(page, '/settings/hq');
      const waiting = page.getByTestId('join-waiting');
      await expect(waiting).toContainText('Step 2 of 3');
      await expect(waiting).toContainText('Waiting for HQ to accept');
      await expect(waiting).toContainText('Hamra shop');
      await expect(waiting).toContainText('tills cannot be added');
      await page.getByRole('button', { name: 'Check now' }).click();
      await expect.poll(() => checks).toBe(1);
      await page.getByTestId('join-cancel').click();
      await expect(page.getByTestId('join-form')).toBeVisible(); // back to asking
    });

    test('declined: HQ’s reason is shown and cancelling clears it', async ({ page }) => {
      let cleared = false;
      await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: unlinked }));
      await page.route('**/api/v1/sync/request', (route) =>
        route.fulfill({ json: cleared ? { state: 'none' } : { ...pending, state: 'declined', declineReason: 'We do not know this shop' } }),
      );
      await page.route('**/api/v1/sync/request/cancel', (route) => {
        cleared = true;
        return route.fulfill({ status: 204, body: '' });
      });
      await adminAt(page, '/settings/hq');
      await expect(page.getByTestId('join-ended')).toContainText('HQ declined the request');
      await expect(page.getByTestId('join-ended')).toContainText('We do not know this shop');
      await page.getByTestId('join-clear').click();
      await expect(page.getByTestId('join-form')).toBeVisible();
    });

    test('step 3: when HQ accepts, the branch shows connected and points to adding the tills', async ({ page }) => {
      let accepted = false;
      await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: accepted ? linked : unlinked }));
      await page.route('**/api/v1/sync/request', (route) => route.fulfill({ json: accepted ? { state: 'none' } : pending }));
      await adminAt(page, '/settings/hq');
      await expect(page.getByTestId('join-waiting')).toBeVisible();
      accepted = true; // HQ's admin accepted: the branch connected by itself
      await expect(page.getByTestId('join-accepted')).toContainText('HQ accepted this branch', { timeout: 15_000 });
      await expect(page.getByRole('link', { name: 'Add the tills' })).toHaveAttribute('href', '/settings/terminals');
      await expect(page.getByTestId('hq-state')).toContainText('Connected');
    });
  });

  test('a branch connected to HQ is told the rate is set at HQ and is not offered the form', async ({ page }) => {
    await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: linked }));
    await adminAt(page, '/settings/rate');
    await expect(page.getByTestId('hq-owns-rate')).toContainText('set at HQ');
    await expect(page.getByRole('button', { name: 'Set the rate' })).toBeHidden();
    await expect(page.getByTestId('current-rate')).toBeVisible(); // the rate it is using is still shown
  });

  test.describe('replacing a lost server (docs/24)', () => {
    const unlinked = { ...linked, linked: false, hqUrl: null, branch: null, connectedAt: null, state: 'unlinked', control: null };
    const withRestore = (restore: unknown, over: Record<string, unknown> = {}) => ({ ...linked, ...over, restore });

    test('a server HQ does not recognise says so, plainly, and what the admin has to do', async ({ page }) => {
      await page.route('**/api/v1/sync/status', (route) =>
        route.fulfill({ json: withRestore({ state: 'blocked', error: null, table: 0, tables: 34 }) }),
      );
      await adminAt(page, '/settings/hq');
      const card = page.getByTestId('restore-card');
      await expect(card).toContainText('HQ does not recognise this server');
      await expect(card).toContainText('Replace server');
      await expect(card).toContainText('Nothing is sent to HQ and nothing can be recorded here');
    });

    test('a restore under way shows how far it is, and says nothing can be recorded meanwhile', async ({ page }) => {
      await page.route('**/api/v1/sync/status', (route) =>
        route.fulfill({ json: withRestore({ state: 'running', error: null, table: 11, tables: 34 }, { state: 'online' }) }),
      );
      await adminAt(page, '/settings/hq');
      await expect(page.getByTestId('restore-card')).toContainText('Restoring this branch’s history from HQ');
      await expect(page.getByTestId('restore-progress')).toContainText('Table 12 of 34');
      await expect(page.getByTestId('restore-progress')).toContainText('Nothing can be recorded');
    });

    test('a restore that failed says why and that this server cannot be used', async ({ page }) => {
      await page.route('**/api/v1/sync/status', (route) =>
        route.fulfill({
          json: withRestore(
            {
              state: 'failed',
              error: 'This database already holds records (sales), so HQ’s history cannot be put back into it.',
              table: 0,
              tables: 34,
            },
            unlinked,
          ),
        }),
      );
      await adminAt(page, '/settings/hq');
      const card = page.getByTestId('restore-card');
      await expect(card).toContainText('The restore did not finish');
      await expect(card).toContainText('already holds records');
      await expect(card).toContainText('install a fresh server');
    });

    test('a branch that is not restoring shows no card, and the code form tells a person replacing a server where the code comes from', async ({
      page,
    }) => {
      await page.route('**/api/v1/sync/status', (route) => route.fulfill({ json: { ...unlinked, restore: null } }));
      await adminAt(page, '/settings/hq');
      await expect(page.getByTestId('restore-card')).toHaveCount(0);
      await page.getByRole('button', { name: 'I have a one-time code from HQ' }).click();
      await expect(page.getByTestId('hq-connect')).toContainText('Replace server');
    });

    test('the till shows a banner while nothing can be recorded, and not otherwise', async ({ page }) => {
      let restoring = true;
      await page.route('**/api/v1/settings/public', async (route) => {
        const real = await route.fetch();
        const body = (await real.json()) as Record<string, unknown>;
        await route.fulfill({ response: real, json: { ...body, restoring } });
      });
      await adminAt(page, '/');
      await expect(page.getByTestId('restoring')).toContainText('Nothing can be recorded on this server right now');
      restoring = false;
      await page.reload();
      await expect(page.getByTestId('checkout').or(page.getByRole('button', { name: 'Open register' }))).toBeVisible();
      await expect(page.getByTestId('restoring')).toHaveCount(0);
    });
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
