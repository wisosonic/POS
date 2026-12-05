import { ADMIN, apiAs, expect, signIn, test } from './helpers';

// Branch accounts (docs/12 §37): an admin makes a manager for the shops, ticks the branches they work at, sets a new temporary password and closes the
// account, all from the screen. The server refuses a short password and says why.
test('an admin makes a branch manager, assigns two shops, resets the password and closes the account', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  for (const [code, name] of [
    ['SSA', 'Staff Shop A'],
    ['SSB', 'Staff Shop B'],
  ]) {
    expect((await api.post('/branches', { code, name, kind: 'sale' })).status()).toBe(201);
  }

  const all = ((await (await api.get('/branches')).json()) as { data: { id: number; code: string }[] }).data;
  const ids = ['SSA', 'SSB'].map((c) => all.find((b) => b.code === c)!.id);

  await page.getByRole('link', { name: 'Branch accounts' }).click();
  await expect(page.getByRole('heading', { name: 'Branch accounts' })).toBeVisible();

  // a short password is refused, with the reason
  await page.getByLabel('Name to sign in with').fill('maya.m');
  await page.getByLabel('Full name').fill('Maya Manager');
  await page.getByLabel('Temporary password (at least 12 characters)').fill('short');
  await page.getByRole('group', { name: 'Works at' }).getByLabel('Staff Shop A').check();
  await page.getByRole('button', { name: 'Add account' }).click();
  await expect(page.getByRole('alert')).toContainText('at least 12 characters');

  await page.getByLabel('Temporary password (at least 12 characters)').fill('a-temporary-pass-1');
  await page.getByRole('button', { name: 'Add account' }).click();
  await expect(page.getByText('Account made for Maya Manager')).toBeVisible();
  const row = page.getByTestId('branch-staff-row').filter({ hasText: 'Maya Manager' });
  await expect(row).toContainText('maya.m');
  await expect(row).toContainText('temporary password');
  await expect(row.getByLabel('Role of Maya Manager')).toHaveValue('manager');

  // a second shop is added by ticking it; the only shop left cannot be unticked (an account must work somewhere)
  await expect(row.getByLabel('Staff Shop A')).toBeDisabled();
  await row.getByLabel('Staff Shop B').click(); // a controlled box: it changes when the server has answered
  await expect
    .poll(async () => {
      const list = (await (await api.get('/branch-staff')).json()) as { data: { username: string; branchIds: number[] }[] };
      return list.data.find((u) => u.username === 'maya.m')?.branchIds.sort();
    })
    .toEqual([...ids].sort());
  await row.getByLabel('Staff Shop A').click();
  await expect
    .poll(async () => {
      const list = (await (await api.get('/branch-staff')).json()) as { data: { username: string; branchIds: number[] }[] };
      return list.data.find((u) => u.username === 'maya.m')?.branchIds;
    })
    .toEqual([ids[1]]);

  // a new temporary password, then the account is closed and reopened
  page.once('dialog', (d) => void d.accept('another-temp-pass-22'));
  await row.getByRole('button', { name: 'New password' }).click();
  await expect(page.getByText('New temporary password set for Maya Manager')).toBeVisible();
  await row.getByRole('button', { name: 'Close account' }).click();
  await expect(row).toContainText('closed');
  await row.getByRole('button', { name: 'Reopen' }).click();
  await expect(row).not.toContainText('closed');

  // nothing the page shows or the API returns carries a password or its hash
  expect(await page.content()).not.toContain('another-temp-pass-22');
  expect(JSON.stringify(await (await api.get('/branch-staff')).json())).not.toContain('argon2');

  // leave the shared test HQ as it was: branches that never connected are problems on the overview, which other tests count
  for (const id of ids) expect((await api.patch(`/branches/${id}`, { active: false })).status()).toBe(200);
});
