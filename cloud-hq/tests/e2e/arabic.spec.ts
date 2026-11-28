import { ADMIN, expect, signIn, test } from './helpers';

// Arabic on the HQ screen in a real browser (docs/18): one button turns a page to Arabic, right to left, before and after signing in; the choice is
// kept; a page that is not translated yet stays in English instead of going blank; and the page works the right way round.
test.describe.configure({ mode: 'serial' });

test('the sign-in page turns to Arabic and right to left, and back', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'HQ sign in' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  await page.getByRole('button', { name: 'العربية' }).click(); // the button names the OTHER language, in its own letters
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول إلى المركز الرئيسي' })).toBeVisible();
  await expect(page.getByLabel('الاسم')).toBeVisible();
  await expect(page.getByLabel('كلمة المرور')).toBeVisible();

  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('heading', { name: 'HQ sign in' })).toBeVisible();
});

test('a person signs in in Arabic, sees the menu and the first pages in Arabic, and the choice is kept', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'العربية' }).click();
  await page.getByLabel('الاسم').fill(ADMIN.name);
  await page.getByLabel('كلمة المرور').fill('not-the-password-at-all');
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible(); // HQ explains a refusal in its own words (English)
  await page.getByLabel('كلمة المرور').fill(ADMIN.password);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'السلسلة اليوم' })).toBeVisible();
  const menu = page.getByRole('navigation', { name: 'القائمة الرئيسية' });
  for (const word of ['نظرة عامة', 'الفروع', 'الكتالوج', 'العملاء', 'المشتريات', 'الرواتب', 'المستخدمون', 'النسخ الاحتياطية'])
    await expect(menu.getByRole('link', { name: word, exact: true })).toBeVisible();
  await expect(menu).toContainText('مدير'); // the role of the person, in words

  // right to left: the menu is on the right of the page, and the page is to its left
  const side = await menu.boundingBox();
  const main = await page.getByRole('main').boundingBox();
  expect(side!.x).toBeGreaterThan(main!.x);

  await menu.getByRole('link', { name: 'الفروع', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'الفروع', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'إضافة فرع' })).toBeVisible();
  await menu.getByRole('link', { name: 'النسخ الاحتياطية', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'النسخ الاحتياطية', level: 1 })).toBeVisible();

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl'); // kept
  await expect(page.getByRole('heading', { name: 'النسخ الاحتياطية', level: 1 })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual(['hq-session']); // the token is still kept for the tab only
  expect(await page.evaluate(() => localStorage.getItem('hq.lang'))).toBe('ar');
});

test('a page that is not translated yet is shown in English inside the Arabic page, never blank', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'العربية' }).click();
  await page.getByLabel('الاسم').fill(ADMIN.name);
  await page.getByLabel('كلمة المرور').fill(ADMIN.password);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'السلسلة اليوم' })).toBeVisible();
  await page.getByRole('navigation', { name: 'القائمة الرئيسية' }).getByRole('link', { name: 'الموظفون', exact: true }).click();
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(/\S/);
  await expect(page.getByRole('main')).not.toBeEmpty();
});

test('the language is changed from inside the menu, and back to English', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'العربية' }).click();
  await expect(page.getByRole('heading', { name: 'السلسلة اليوم' })).toBeVisible();
  await page.getByRole('navigation', { name: 'القائمة الرئيسية' }).getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('the HR pages in Arabic: people, attendance, the schedule and its shifts, payroll and pay setup', async ({ page }) => {
  // set-up in English through the API: one person with no branch, so no later spec's shop picker or purchasing list ever meets this test
  await signIn(page, ADMIN.name, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'The chain today' })).toBeVisible();
  const token = await page.evaluate(() => (JSON.parse(sessionStorage.getItem('hq-session') ?? 'null') as { token: string }).token);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  expect(
    (await page.request.post('/api/v1/employees', { headers, data: { code: 'AR1', name: 'Nour Haddad', branchIds: [] } })).status(),
  ).toBe(201);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'العربية' }).click();
  const menu = page.getByRole('navigation', { name: 'القائمة الرئيسية' });

  await menu.getByRole('link', { name: 'الموظفون', exact: true }).click();
  const person = page.getByTestId('employee-row').filter({ hasText: 'Nour Haddad' });
  await expect(person).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'الرقم السري' })).toBeVisible();
  await expect(person.getByRole('button', { name: 'تعيين رقم سري' })).toBeVisible();
  await expect(person.getByRole('button', { name: 'إعطاء حساب دخول' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'إضافة شخص' })).toBeVisible();

  await menu.getByRole('link', { name: 'الحضور', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'الحضور', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'إضافة تسجيل فائت' })).toBeVisible();
  await expect(page.getByText('لا تسجيلات في هذه الفترة.')).toBeVisible();

  await menu.getByRole('link', { name: 'الجدول', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'جدول المناوبات' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'الخطة وما حدث' })).toBeVisible();
  await page.getByRole('tab', { name: 'المناوبات والعطل' }).click();
  await page.getByLabel('الاسم', { exact: true }).first().fill('Dawn');
  await page.getByRole('button', { name: 'إضافة المناوبة' }).click();
  await expect(page.getByText('أُضيفت المناوبة.')).toBeVisible();
  const shift = page.getByTestId('shift-row').filter({ hasText: 'Dawn' });
  await expect(shift).toContainText('08:00 إلى 16:00'); // the hours of a shift read in Arabic
  await page.getByLabel('تبدأ (س:د)').fill('22:00');
  await page.getByLabel('الاسم', { exact: true }).first().fill('Dusk');
  await page.getByRole('button', { name: 'إضافة المناوبة' }).click();
  await expect(page.getByTestId('shift-row').filter({ hasText: 'Dusk' })).toContainText('(اليوم التالي)');
  await page.getByLabel('الاسم', { exact: true }).first().fill('Bad');
  await page.getByLabel('تبدأ (س:د)').fill('25:99');
  await expect(page.getByRole('button', { name: 'إضافة المناوبة' })).toBeDisabled(); // a time that is not a time cannot be sent, in Arabic too

  await page.getByRole('tab', { name: 'الإجازات' }).click();
  await expect(page.getByRole('heading', { name: 'أنواع الإجازات' })).toBeVisible();

  await menu.getByRole('link', { name: 'الرواتب', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'الرواتب', level: 1 })).toBeVisible();
  await expect(page.getByText('لا توجد دورات رواتب بعد.')).toBeVisible();
  await menu.getByRole('link', { name: 'إعداد الرواتب', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'كيف يُدفع للشخص' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'القروض والسلف' })).toBeVisible();
});
