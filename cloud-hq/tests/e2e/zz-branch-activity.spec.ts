import { ADMIN, apiAs, expect, signIn, test } from './helpers';

// The owner's live board in a real browser (docs/21-till-and-branch-activity.md): a branch that reports, one that has never connected, a till that needs a look, the tills of a branch,
// a figure that changes by itself, and the page in Arabic. (Named zz- so it runs after the others, which share this HQ: it adds two branches.)
test.describe.configure({ mode: 'serial' });

const report = (over: Record<string, unknown> = {}) => ({
  at: new Date().toISOString(),
  version: '1.0.0',
  protocol: 1,
  uptimeSeconds: 7200,
  today: {
    sales: 5,
    totalLbp: 650_000,
    voids: 0,
    returns: 1,
    returnedLbp: 50_000,
    lastSaleAt: new Date().toISOString(),
    hourlySales: Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 13 ? 1 : 0)),
    hourlyLbp: Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 13 ? 130_000 : 0)),
  },
  tillsSummary: { tills: 2, online: 1, away: 0, offline: 1, notSetUp: 0, registersOpen: 2, withAlerts: 1 },
  tills: [
    {
      code: 'T1',
      name: 'Till 1',
      state: 'online',
      registerOpen: true,
      openedBy: 'Sara',
      salesToday: 5,
      totalTodayLbp: 650_000,
      lastSaleAt: new Date().toISOString(),
      alerts: [],
    },
    {
      code: 'T2',
      name: 'Till 2',
      state: 'offline',
      registerOpen: true,
      openedBy: 'Ali',
      salesToday: 0,
      totalTodayLbp: 0,
      lastSaleAt: null,
      alerts: ['OFFLINE_WITH_MONEY'],
    },
  ],
  backup: { configured: true, lastBackupAt: new Date().toISOString(), stale: false, lastOk: true },
  outbox: 3,
  ...over,
});

let branchToken = '';

test('a branch reports and the board shows its tills, and a till that needs a look makes the branch need a look', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const api = await apiAs(page);
  const made = await api.post('/branches', { code: 'ACT', name: 'Activity branch' });
  expect(made.status()).toBe(201);
  const enrol = await page.request.post('/api/v1/sync/enrol', { data: { code: ((await made.json()) as { enrolCode: string }).enrolCode } });
  branchToken = ((await enrol.json()) as { token: string }).token;
  expect((await api.post('/branches', { code: 'NEW', name: 'Not yet connected' })).status()).toBe(201);
  const sent = await page.request.post('/api/v1/sync/status', { headers: { 'X-Branch-Token': branchToken }, data: report() });
  expect(sent.status()).toBe(200);

  await page.getByRole('link', { name: 'Branch activity' }).click();
  await expect(page.getByRole('heading', { name: 'Branch activity' })).toBeVisible();
  await expect(page.getByTestId('activity-summary')).toBeVisible();

  const card = page.locator('[data-testid="branch-card"][data-code="ACT"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'attention');
  await expect(card).toContainText('Needs a look');
  await expect(card).toContainText('One or more of its tills needs a look.');
  await expect(card.locator('.branch-figures')).toContainText('1 of 2'); // tills answering
  await expect(card.locator('.branch-figures')).toContainText('5'); // sales today
  await expect(card).toContainText('650,000');
  await expect(card).toContainText('Report just now');

  const never = page.locator('[data-testid="branch-card"][data-code="NEW"]');
  await expect(never).toHaveAttribute('data-status', 'neverConnected');
  await expect(never).toContainText('Not connected yet');

  // its tills
  await card.getByRole('button', { name: 'Show the tills' }).click();
  await expect(card.getByTestId('till-row')).toHaveCount(2);
  await expect(card).toContainText('Stopped answering with its register open');
  await expect(card).toContainText('Not answering');
  await card.getByRole('button', { name: 'Hide the tills' }).click();
  await expect(card.getByTestId('till-row')).toHaveCount(0);
});

test('a figure changes by itself when the branch reports again (the page asks every few seconds, with no reload)', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await page.getByRole('link', { name: 'Branch activity' }).click();
  const card = page.locator('[data-testid="branch-card"][data-code="ACT"]');
  await expect(card.locator('.branch-figures strong').nth(2)).toHaveText('5');
  const sent = await page.request.post('/api/v1/sync/status', {
    headers: { 'X-Branch-Token': branchToken },
    data: report({ today: { ...report().today, sales: 9, totalLbp: 1_200_000 } }),
  });
  expect(sent.status()).toBe(200);
  await expect(card.locator('.branch-figures strong').nth(2)).toHaveText('9', { timeout: 15_000 });
  await expect(card).toContainText('1,200,000');
});

test('the board reads in Arabic, right to left, with the words for the states and what is wrong', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await page.getByRole('link', { name: 'Branch activity' }).click();
  await page.getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'نشاط الفروع' })).toBeVisible();
  const card = page.locator('[data-testid="branch-card"][data-code="ACT"]');
  await expect(card).toContainText('يحتاج إلى انتباه');
  await expect(card).toContainText('صندوق أو أكثر من صناديقه يحتاج إلى انتباه.');
  await expect(page.locator('[data-testid="branch-card"][data-code="NEW"]')).toContainText('لم يتصل بعد');
  await card.getByRole('button', { name: 'عرض الصناديق' }).click();
  await expect(card).toContainText('لا يستجيب');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});
