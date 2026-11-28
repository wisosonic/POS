import { test, expect, type Page } from '@playwright/test';

// docs/19 (H2): the admin sets how the printer is connected, on the till PC. The dev web server has no till server behind it, so the
// answers of /till/hardware... are made up here and the calls are recorded (the real routes are covered by
// till/agent/tests/hardware.test.ts). What this proves is the page: what it offers, what it sends and what it says back.
type Printer = Record<string, unknown> | null;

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

/** A made-up till server: remembers the saved printer, lists a few devices, and keeps what the page sent. */
async function fakeTill(page: Page, opts: { testOk?: boolean; localOnly?: boolean; drawerOk?: boolean; scanOk?: boolean } = {}) {
  const sent: { method: string; path: string; body: unknown; auth: string | undefined }[] = [];
  let saved: Printer = null;
  let drawer: Printer = null;
  let scanner: Printer = null;
  const describe = (p: Printer) => (p ? `saved:${JSON.stringify(p)}` : "The branch server's own printer");
  await page.route('**/till/hardware**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.postData() ? (JSON.parse(req.postData()!) as Record<string, unknown>) : undefined;
    sent.push({ method: req.method(), path, body, auth: req.headers().authorization });
    const json = (status: number, value: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (opts.localOnly) return json(403, { code: 'LOCAL_ONLY', detail: 'x' });
    const view = () => ({
      printer: saved,
      description: describe(saved),
      drawer,
      drawerDescription: drawer ? `drawer:${JSON.stringify(drawer)}` : 'Through the printer, as before',
      scanner,
      scannerDescription: scanner ? `scanner:${JSON.stringify(scanner)}` : 'Keyboard scanner (nothing to set up)',
    });
    if (path === '/till/hardware' && req.method() === 'GET') return json(200, view());
    if (path === '/till/hardware' && req.method() === 'PUT') {
      // like the real one: a body with only one of them leaves the other as it is
      if (body && 'printer' in body) saved = (body.printer as Printer) ?? null;
      if (body && 'drawer' in body) drawer = (body.drawer as Printer) ?? null;
      if (body && 'scanner' in body) scanner = (body.scanner as Printer) ?? null;
      return json(200, view());
    }
    if (path === '/till/hardware/test-scan')
      return json(
        200,
        opts.scanOk === false
          ? { ok: false, detail: 'Nothing was scanned in time. Check the port, the speed and that the scanner sends an end of line.' }
          : { ok: true, code: '5287000107945' },
      );
    if (path === '/till/hardware/test-drawer')
      return json(200, opts.drawerOk === false ? { ok: false, detail: 'Cannot open COM9: access denied' } : { ok: true });
    if (path === '/till/hardware/printers') return json(200, { printers: ['Microsoft Print to PDF', 'POS-80'] });
    if (path === '/till/hardware/ports')
      return json(200, {
        ports: [
          { port: 'COM3', label: 'USB Serial (COM3)' },
          { port: 'COM6', label: 'Standard Serial over Bluetooth link (COM6)' },
        ],
      });
    if (path === '/till/hardware/test-print')
      return json(
        200,
        opts.testOk === false ? { ok: false, detail: 'Cannot reach the network printer at 192.168.1.9:9100 (ECONNREFUSED)' } : { ok: true },
      );
    return json(404, { code: 'NOT_FOUND' });
  });
  return { sent, saved: () => saved, drawer: () => drawer, scanner: () => scanner };
}

const printerForm = (page: Page) => page.getByRole('form', { name: 'Receipt printer' });
const scannerForm = (page: Page) => page.getByRole('form', { name: 'Barcode scanner' });
const drawerForm = (page: Page) => page.getByRole('form', { name: 'Cash drawer' });

test('the admin chooses a Windows printer, tests it, saves it, and can go back to the branch server printer', async ({ page }) => {
  const till = await fakeTill(page);
  await adminAt(page, '/settings/hardware');
  await expect(page.getByRole('heading', { name: 'Hardware', level: 1 })).toBeVisible();
  await expect(page.getByText("The branch server's own printer")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Test print' })).toBeDisabled(); // nothing to test while the branch server prints

  await page.getByLabel('How the printer is connected').selectOption({ label: 'USB: a printer installed in Windows' });
  await expect(printerForm(page).getByRole('button', { name: 'Save' })).toBeDisabled(); // no printer chosen yet
  await expect(page.getByText('Choose the printer from the list')).toBeVisible();
  await page.getByRole('combobox', { name: /^Printer/ }).selectOption('POS-80');

  await page.getByRole('button', { name: 'Test print' }).click();
  await expect(page.getByTestId('printer-result')).toContainText('A test slip was sent');
  const tested = till.sent.find((c) => c.path === '/till/hardware/test-print');
  expect(tested?.body).toEqual({ printer: { transport: 'windows', name: 'POS-80' } });
  expect(tested?.auth).toMatch(/^Bearer \S+/); // the admin's sign-in goes along
  expect(till.saved()).toBeNull(); // trying is not saving

  await printerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. Receipts from this till now use this printer.')).toBeVisible();
  expect(till.saved()).toEqual({ transport: 'windows', name: 'POS-80' });

  await page.reload();
  await expect(page.getByRole('combobox', { name: /^Printer/ })).toHaveValue('POS-80'); // kept

  await page.getByLabel('How the printer is connected').selectOption({ label: 'The branch server prints (as before)' });
  await printerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => till.saved()).toBeNull();
});

test('a COM port printer: the ports Windows lists, the speed, and a saved setting', async ({ page }) => {
  const till = await fakeTill(page);
  await adminAt(page, '/settings/hardware');
  await page.getByLabel('How the printer is connected').selectOption({ label: 'COM port (USB-serial or Bluetooth)' });
  await expect(page.getByText('pair it in Windows first')).toBeVisible();
  await page.getByRole('combobox', { name: /^COM port/ }).selectOption({ label: 'Standard Serial over Bluetooth link (COM6)' });
  await page.getByRole('combobox', { name: /^Speed/ }).selectOption('115200');
  await printerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. Receipts from this till now use this printer.')).toBeVisible();
  expect(till.saved()).toEqual({ transport: 'com', port: 'COM6', baudRate: 115200 });
});

test('a network printer: only a shop network address can be saved, and a failed test says why', async ({ page }) => {
  const till = await fakeTill(page, { testOk: false });
  await adminAt(page, '/settings/hardware');
  await page.getByLabel('How the printer is connected').selectOption({ label: 'Network (LAN)' });
  await page.getByRole('textbox', { name: /^Printer address/ }).fill('8.8.8.8');
  await expect(printerForm(page).getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(page.getByText('Type the printer address on the shop network')).toBeVisible();
  await page.getByRole('textbox', { name: /^Printer address/ }).fill('192.168.1.9');
  await page.getByRole('textbox', { name: /^Port/ }).fill('70000');
  await expect(printerForm(page).getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.getByRole('textbox', { name: /^Port/ }).fill('9100');
  await page.getByRole('button', { name: 'Test print' }).click();
  await expect(page.getByTestId('printer-result')).toContainText('Cannot reach the network printer');
  expect(till.saved()).toBeNull();
});

test('opened away from the till PC the page says so and offers nothing to change', async ({ page }) => {
  await fakeTill(page, { localOnly: true });
  await adminAt(page, '/settings/hardware');
  await expect(page.getByText('Open this page on the till PC itself')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
});

test('only the admin has the Hardware page', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Username').fill('cashier');
  await page.getByLabel('Password').fill(process.env.E2E_CASHIER_PASSWORD ?? 'test-cashier-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('checkout').or(page.getByRole('button', { name: 'Open register' }))).toBeVisible();
  await page.goto('/settings/hardware');
  await expect(page).toHaveURL(/\/settings\/appearance/); // sent back, like the other admin pages
});

test('the cash drawer: through the printer with the other pin and a longer pulse, tested before it is saved, and the printer is left alone', async ({
  page,
}) => {
  const till = await fakeTill(page);
  await adminAt(page, '/settings/hardware');
  await expect(drawerForm(page).getByText('Through the printer, as before')).toBeVisible(); // nothing saved: the default
  await drawerForm(page).getByLabel('Drawer connector on the printer').selectOption('5');
  await drawerForm(page).getByLabel('Pulse length (milliseconds)').fill('5'); // too short
  await expect(drawerForm(page).getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(drawerForm(page).getByText('The pulse is a whole number of milliseconds from 10 to 500')).toBeVisible();
  await drawerForm(page).getByLabel('Pulse length (milliseconds)').fill('120');

  await drawerForm(page).getByRole('button', { name: 'Test drawer' }).click();
  await expect(page.getByTestId('drawer-result')).toContainText('The drawer was told to open');
  const tested = till.sent.find((c) => c.path === '/till/hardware/test-drawer');
  expect(tested?.body).toEqual({ drawer: { transport: 'printer', pin: 5, pulseMs: 120 } });
  expect(till.drawer()).toBeNull(); // trying is not saving

  await drawerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. The cash drawer now opens this way.')).toBeVisible();
  expect(till.drawer()).toEqual({ transport: 'printer', pin: 5, pulseMs: 120 });
  expect(till.saved()).toBeNull(); // saving the drawer sent no printer
  const put = till.sent.filter((c) => c.method === 'PUT').at(-1);
  expect(put?.body).toEqual({ drawer: { transport: 'printer', pin: 5, pulseMs: 120 } });

  await page.reload();
  await expect(drawerForm(page).getByLabel('Drawer connector on the printer')).toHaveValue('5'); // kept
  await expect(drawerForm(page).getByLabel('Pulse length (milliseconds)')).toHaveValue('120');
});

test('a drawer on its own COM port: the ports Windows lists, and a drawer that does not open says why', async ({ page }) => {
  const till = await fakeTill(page, { drawerOk: false });
  await adminAt(page, '/settings/hardware');
  await drawerForm(page).getByLabel('How the drawer is opened').selectOption({ label: 'Its own COM port' });
  await expect(drawerForm(page).getByRole('button', { name: 'Test drawer' })).toBeDisabled(); // no port yet
  await drawerForm(page).getByLabel('Drawer COM port').selectOption({ label: 'USB Serial (COM3)' });
  await drawerForm(page).getByRole('button', { name: 'Test drawer' }).click();
  await expect(page.getByTestId('drawer-result')).toContainText('Cannot open COM9');
  await drawerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => till.drawer()).toEqual({ transport: 'com', port: 'COM3', baudRate: 9600, pin: 2, pulseMs: 50 });
});

test('a drawer on the network accepts only a shop network address', async ({ page }) => {
  const till = await fakeTill(page);
  await adminAt(page, '/settings/hardware');
  await drawerForm(page).getByLabel('How the drawer is opened').selectOption({ label: 'Network (LAN)' });
  await drawerForm(page).getByLabel('Drawer address').fill('8.8.8.8');
  await expect(drawerForm(page).getByRole('button', { name: 'Save' })).toBeDisabled();
  await drawerForm(page).getByLabel('Drawer address').fill('192.168.1.60');
  await drawerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => till.drawer()).toEqual({ transport: 'lan', host: '192.168.1.60', port: 9100, pin: 2, pulseMs: 50 });
});

test('a scanner on a COM port: the port is chosen, the scan is tested before saving, and only the scanner is saved', async ({ page }) => {
  const till = await fakeTill(page);
  await adminAt(page, '/settings/hardware');
  await expect(scannerForm(page).getByText('Keyboard scanner (nothing to set up)')).toBeVisible();
  await scannerForm(page).getByLabel('How the scanner is connected').selectOption({ label: 'COM port (USB-serial or Bluetooth)' });
  await expect(scannerForm(page).getByRole('button', { name: 'Test scan' })).toBeDisabled(); // no port yet
  await scannerForm(page).getByLabel('Scanner COM port').selectOption({ label: 'USB Serial (COM3)' });
  await scannerForm(page).getByRole('button', { name: 'Test scan' }).click();
  await expect(page.getByTestId('scan-result')).toContainText('Read: 5287000107945');
  expect(till.sent.find((c) => c.path === '/till/hardware/test-scan')?.body).toEqual({
    scanner: { transport: 'com', port: 'COM3', baudRate: 9600 },
  });
  expect(till.scanner()).toBeNull(); // trying is not saving

  await scannerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. The till now reads the scanner this way.')).toBeVisible();
  expect(till.scanner()).toEqual({ transport: 'com', port: 'COM3', baudRate: 9600 });
  expect(till.saved()).toBeNull(); // the printer and the drawer were not touched
  expect(till.drawer()).toBeNull();
  expect(till.sent.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({ scanner: { transport: 'com', port: 'COM3', baudRate: 9600 } });
});

test('a scanner that reads nothing says why, and a network scanner takes only a shop network address', async ({ page }) => {
  const till = await fakeTill(page, { scanOk: false });
  await adminAt(page, '/settings/hardware');
  await scannerForm(page).getByLabel('How the scanner is connected').selectOption({ label: 'Network (LAN)' });
  await scannerForm(page).getByLabel('Scanner address').fill('8.8.8.8');
  await expect(scannerForm(page).getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(scannerForm(page).getByText('Type the scanner address on the shop network')).toBeVisible();
  await scannerForm(page).getByLabel('Scanner address').fill('192.168.1.70');
  await scannerForm(page).getByLabel('Scanner port').fill('4001');
  await scannerForm(page).getByRole('button', { name: 'Test scan' }).click();
  await expect(page.getByTestId('scan-result')).toContainText('Nothing was scanned in time');
  await scannerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => till.scanner()).toEqual({ transport: 'lan', host: '192.168.1.70', port: 4001 });
});

test('a keyboard scanner is tested on the page itself: the burst of keys it makes is read', async ({ page }) => {
  await fakeTill(page);
  await adminAt(page, '/settings/hardware');
  await scannerForm(page).getByRole('button', { name: 'Test scan' }).click();
  await expect(scannerForm(page).getByText('Scan a barcode now…')).toBeVisible();
  await page.keyboard.type('5287000107945', { delay: 5 }); // a scanner types fast and ends with Enter
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('scan-result')).toContainText('Read: 5287000107945');
});

test('a scan read from a COM port reaches the till like a keyboard scan: the product is in the cart', async ({ page }) => {
  const TOWEL = '5287000107945';
  let delivered = false;
  await page.route('**/till/scanner', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ configured: true, seq: 4, state: 'connected', detail: null, lastScanAt: null, description: 'COM3 at 9600' }),
    }),
  );
  await page.route('**/till/scans**', async (route) => {
    if (!delivered) {
      delivered = true;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ seq: 5, scans: [{ seq: 5, code: TOWEL }] }) });
    }
    await new Promise((r) => setTimeout(r, 700)); // like the long wait of the real one
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ seq: 5, scans: [] }) }).catch(() => undefined);
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill('cashier');
  await page.getByLabel('Password').fill(process.env.E2E_CASHIER_PASSWORD ?? 'test-cashier-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const open = page.getByRole('button', { name: 'Open register' });
  await expect(open.or(page.getByTestId('checkout'))).toBeVisible();
  if (await open.isVisible()) {
    await page.getByLabel('Cash LBP').fill('3000000');
    await page.getByLabel('Cash USD').fill('70');
    await open.click();
  }
  await expect(page.getByTestId('checkout')).toBeVisible();
  await expect(page.getByTestId('cart-row')).toHaveCount(1); // nobody typed anything: the scan came from the till program
  expect(delivered).toBe(true);
});
