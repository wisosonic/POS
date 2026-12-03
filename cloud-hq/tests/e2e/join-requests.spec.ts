import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { ADMIN, expect, signIn, test } from './helpers';

// Branches asking to join the chain (docs/12 §26), seen from HQ: a branch's setup wizard sends the request (here, the open door is called directly, as the
// branch server does), an admin finds it on the Branches page, and accepts it (the branch appears, connected) or declines it (with a reason).
test.describe.configure({ mode: 'serial' });

const secret = () => randomBytes(32).toString('base64url');
async function ask(page: Page, s: string, body: Record<string, unknown>) {
  const res = await page.request.post('/api/v1/sync/requests', { data: { secret: s, kind: 'sale', ...body } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { id: number }).id;
}
const statusOf = async (page: Page, id: number, s: string) =>
  (await (await page.request.post('/api/v1/sync/requests/status', { data: { id, secret: s } })).json()) as Record<string, unknown>;

test('a waiting request is found on the Branches page and in the menu, and accepting it creates the branch, connected', async ({
  page,
}) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const s = secret();
  const id = await ask(page, s, { name: 'Zahle shop', code: 'ZAH', note: 'second floor, near the bank' });

  await page.getByRole('link', { name: 'Branches' }).click();
  const panel = page.getByTestId('join-requests');
  await expect(panel).toContainText('Branches asking to join');
  const row = panel.getByTestId('join-request').filter({ hasText: 'Zahle shop' });
  await expect(row).toContainText('wants the code ZAH');
  await expect(row).toContainText('second floor, near the bank');
  await expect(page.getByTestId('requests-badge')).toHaveText(/\d+/); // the menu says something is waiting

  // the admin may change what the branch asked for before accepting
  await row.getByTestId('join-accept').click();
  await expect(row.getByTestId('join-code')).toHaveValue('ZAH');
  await row.getByTestId('join-name').fill('Zahle');
  await row.getByTestId('join-accept-confirm').click();

  await expect(page.getByRole('row').filter({ hasText: 'Zahle' }).getByText('connected', { exact: true })).toBeVisible();
  await expect(panel.getByTestId('join-request').filter({ hasText: 'Zahle shop' })).toHaveCount(0);
  expect(await statusOf(page, id, s)).toMatchObject({ status: 'accepted', branch: { code: 'ZAH', name: 'Zahle' } });
});

test('declining asks for a reason that the branch is shown, and a taken code is refused in words', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  const s1 = secret();
  const s2 = secret();
  await ask(page, s1, { name: 'Copycat', code: 'ZAH' }); // ZAH was taken by the test above
  const id2 = await ask(page, s2, { name: 'Unknown shop' });

  await page.getByRole('link', { name: 'Branches' }).click();
  const copycat = page.getByTestId('join-request').filter({ hasText: 'Copycat' });
  await copycat.getByTestId('join-accept').click();
  await copycat.getByTestId('join-accept-confirm').click();
  await expect(copycat.getByRole('alert')).toContainText('already exists');
  await copycat.getByRole('button', { name: 'Cancel' }).click();
  await copycat.getByTestId('join-decline').click(); // nothing is left waiting after this test
  await copycat.getByTestId('join-decline-confirm').click();
  await expect(page.getByTestId('join-request').filter({ hasText: 'Copycat' })).toHaveCount(0);

  const unknown = page.getByTestId('join-request').filter({ hasText: 'Unknown shop' });
  await unknown.getByTestId('join-decline').click();
  await unknown.getByTestId('join-reason').fill('We do not know this shop');
  await unknown.getByTestId('join-decline-confirm').click();
  await expect(page.getByTestId('join-request').filter({ hasText: 'Unknown shop' })).toHaveCount(0);
  expect(await statusOf(page, id2, s2)).toEqual({ status: 'declined', reason: 'We do not know this shop' });
});

test('the page shows no panel when nothing is waiting, and a request is shown as plain text (nothing in it runs)', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await ask(page, secret(), { name: '<img src=x onerror=alert(1)>', note: '<script>alert(2)</script>' });
  await page.getByRole('link', { name: 'Branches' }).click();
  const row = page.getByTestId('join-request').filter({ hasText: '<img src=x onerror=alert(1)>' });
  await expect(row).toContainText('<script>alert(2)</script>'); // shown as text
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  await row.getByTestId('join-decline').click();
  await row.getByTestId('join-decline-confirm').click();
  await expect(page.getByTestId('join-requests')).toHaveCount(0); // empty again (the copycat was declined above)
});
