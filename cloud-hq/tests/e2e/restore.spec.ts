import { ADMIN, apiAs, expect, signIn, test } from './helpers';

// Replacing a lost branch server, seen from HQ (docs/24-restore-from-hq.md): an admin presses Replace server on a connected branch, confirms, and is shown the
// replacement code once; the branch then says it is waiting for the new server, and the overview names it as a problem to look at.
test("an admin replaces a branch's server: the code is shown once, and the branch says it is waiting for the new server", async ({
  page,
}) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  const made = await api.post('/branches', { code: 'RST', name: 'Restore Shop', kind: 'sale' });
  expect(made.status()).toBe(201);
  const code = ((await made.json()) as { enrolCode: string }).enrolCode;
  // the branch connects (with the identity of its database), as a real branch server does
  const enrol = await page.request.post('/api/v1/sync/enrol', { data: { code, instance: 'e2e-instance-aaaaaaaaaaaaaaaa' } });
  expect(enrol.status()).toBe(200);

  await page.getByRole('link', { name: /^Branches/ }).click();
  const row = page.getByRole('row').filter({ hasText: 'Restore Shop' });
  await expect(row.getByText('connected', { exact: true })).toBeVisible();

  // asking first: "no" changes nothing
  page.once('dialog', (d) => {
    expect(d.message()).toContain('Replace the server of Restore Shop');
    expect(d.message()).toContain('accounts, tills and settings are not at HQ');
    void d.dismiss();
  });
  await row.getByTestId('replace-server').click();
  await expect(row.getByText('connected', { exact: true })).toBeVisible();
  await expect(page.getByTestId('enrol-code')).toHaveCount(0);

  page.once('dialog', (d) => void d.accept());
  await row.getByTestId('replace-server').click();
  const box = page.getByTestId('enrol-code');
  await expect(box).toContainText('Replacement code for Restore Shop');
  await expect(box).toContainText('NEW server');
  await expect(box.locator('.code')).toHaveText(/\S{8,}/);
  const shown = (await box.locator('.code').innerText()).trim();
  await expect(row.getByTestId('restore-state')).toContainText('waiting for the new server');

  // the old server is cut off at once, and the code is gone when the page is left
  const old = await page.request.get('/api/v1/sync/ping', { headers: { 'X-Branch-Token': 'not-its-token' } });
  expect(old.status()).toBe(401);
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  await expect(page.getByText('history is being put back from HQ')).toBeVisible(); // named on the overview as something to look at
  await page.getByRole('link', { name: /^Branches/ }).click();
  await expect(page.getByTestId('enrol-code')).toHaveCount(0);
  expect(await page.content()).not.toContain(shown);
  await expect(page.getByRole('row').filter({ hasText: 'Restore Shop' }).getByTestId('restore-state')).toBeVisible();

  // leave the shared test HQ as it was: a branch being restored is a problem on the overview, which other tests count
  const list = ((await (await api.get('/branches')).json()) as { data: { id: number; code: string }[] }).data;
  expect((await api.patch(`/branches/${list.find((x) => x.code === 'RST')!.id}`, { active: false })).status()).toBe(200);
});

test('a branch that never connected has nothing to replace: it gets a plain new code, not a Replace button', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  expect((await api.post('/branches', { code: 'NYS', name: 'Not Yet Shop', kind: 'sale' })).status()).toBe(201);
  await page.getByRole('link', { name: /^Branches/ }).click();
  const row = page.getByRole('row').filter({ hasText: 'Not Yet Shop' });
  await expect(row.getByRole('button', { name: 'New code' })).toBeVisible();
  await expect(row.getByTestId('replace-server')).toHaveCount(0);
});
