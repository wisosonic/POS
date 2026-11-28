import net from 'node:net';
import os from 'node:os';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

// The Settings > Hardware page (docs/19) under the REAL setup of a till PC: the built app served by the till's own server under the
// Content-Security-Policy, in front of a real branch server. Here the page talks to the REAL till server (nothing is made up, unlike
// tests/e2e/hardware.spec.ts): the admin's sign-in is checked by the real branch server, `hardware.json` is really written, a LAN printer
// and a LAN drawer receive the real bytes, and a LAN scanner's code comes through the real scan feed. The "devices" are plain TCP
// listeners on this PC. A till only accepts a shop-network address (10.x, 172.16-31.x, 192.168.x), so the test uses this PC's own address on
// the shop network and is skipped on a PC that has none.
test.describe.configure({ mode: 'serial' });

/** This PC's own address on a shop network, or null. */
function shopAddress(): string | null {
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x = 0, y = 0] = a.address.split('.').map(Number);
      if (x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)) return a.address;
    }
  return null;
}

/** A device that listens on this PC and keeps everything it receives; `accepted` are the connections made to it (a scanner is connected to). */
async function fakeDevice() {
  const received: Buffer[] = [];
  const accepted: net.Socket[] = [];
  const server = net.createServer((s) => {
    accepted.push(s);
    s.on('data', (c) => received.push(c));
    s.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    bytes: () => Buffer.concat(received),
    accepted,
    async close() {
      for (const s of accepted) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

const until = async (check: () => boolean | Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return check();
};

async function signInAs(page: Page, user: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const open = page.getByRole('button', { name: 'Open register' });
  await expect(open.or(page.getByTestId('checkout'))).toBeVisible();
  if (await open.isVisible()) {
    await page.getByLabel('Cash LBP').fill('1000000');
    await open.click();
    await expect(page.getByTestId('checkout')).toBeVisible();
  }
}

/** A sign-in token for the till server's own checks, got the way a screen gets it (through the till server, to the branch server). */
async function tokenOf(request: APIRequestContext, user: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { username: user, password } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { accessToken: string }).accessToken;
}

/** Put the till back to "nothing set" whatever a test did, so no later test (or run) meets a setting. */
async function clear(request: APIRequestContext) {
  const token = await tokenOf(request, 'admin', 'test-admin-pass');
  const res = await request.put('/till/hardware', {
    headers: { Authorization: `Bearer ${token}` },
    data: { printer: null, drawer: null, scanner: null },
  });
  expect(res.status()).toBe(200);
}

const host = shopAddress();
test.skip(host === null, 'this PC has no address on a shop network (10.x, 172.16-31.x, 192.168.x), which a till needs for a LAN device');

test.afterAll(async ({ request }) => {
  await clear(request);
});

test('the printer and the drawer: a test slip and a drawer pulse arrive as real bytes, the setting is really saved, and it survives a reload', async ({
  page,
  request,
}) => {
  const csp: string[] = [];
  page.on('console', (m) => {
    if (/content security policy/i.test(m.text())) csp.push(m.text());
  });
  const printer = await fakeDevice();
  try {
    await signInAs(page, 'admin', 'test-admin-pass');
    await page.goto('/settings/hardware');
    await expect(page.getByRole('heading', { name: 'Hardware', level: 1 })).toBeVisible();
    await expect(page.getByText("The branch server's own printer")).toBeVisible(); // nothing set: a till works as before

    const form = page.getByRole('form', { name: 'Receipt printer' });
    await form.getByLabel('How the printer is connected').selectOption({ label: 'Network (LAN)' });
    await form.getByRole('textbox', { name: /^Printer address/ }).fill(host!);
    await form.getByRole('textbox', { name: /^Port/ }).fill(String(printer.port));

    // the real till server sends the test slip to the "printer" (the sign-in is checked with the real branch server)
    await form.getByRole('button', { name: 'Test print' }).click();
    await expect(page.getByTestId('printer-result')).toContainText('A test slip was sent');
    expect(await until(() => printer.bytes().toString('latin1').includes('POS TEST PRINT'))).toBe(true);
    expect((await (await request.get('/till/hardware')).json()).printer).toBeNull(); // trying is not saving

    await form.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved. Receipts from this till now use this printer.')).toBeVisible();
    const saved = (await (await request.get('/till/hardware')).json()) as { printer: unknown };
    expect(saved.printer).toEqual({ transport: 'lan', host, port: printer.port }); // really written by the till server

    // the drawer opens through that printer: ESC @ then the pulse ESC p, pin 2, 50 ms
    const before = printer.bytes().length;
    const drawer = page.getByRole('form', { name: 'Cash drawer' });
    await drawer.getByRole('button', { name: 'Test drawer' }).click();
    await expect(page.getByTestId('drawer-result')).toContainText('The drawer was told to open');
    expect(await until(() => printer.bytes().length >= before + 7)).toBe(true);
    expect([...printer.bytes().subarray(before)]).toEqual([0x1b, 0x40, 0x1b, 0x70, 0x00, 25, 50]);
    await drawer.getByLabel('Drawer connector on the printer').selectOption('5');
    await drawer.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved. The cash drawer now opens this way.')).toBeVisible();
    // the printer was not touched by saving the drawer
    expect((await (await request.get('/till/hardware')).json()).printer).toEqual({ transport: 'lan', host, port: printer.port });

    await page.reload();
    await expect(page.getByRole('form', { name: 'Receipt printer' }).getByLabel('How the printer is connected')).toHaveValue('lan');
    await expect(page.getByRole('form', { name: 'Cash drawer' }).getByLabel('Drawer connector on the printer')).toHaveValue('5');
    expect(csp).toEqual([]); // the policy blocked nothing on the page
  } finally {
    await printer.close();
  }
});

test('a scanner on the network: the till connects to it, says so, and what it reads comes through the real scan feed', async ({
  page,
  request,
}) => {
  const scanner = await fakeDevice();
  try {
    await signInAs(page, 'admin', 'test-admin-pass');
    await page.goto('/settings/hardware');
    const card = page.getByRole('form', { name: 'Barcode scanner' });
    await card.getByLabel('How the scanner is connected').selectOption({ label: 'Network (LAN)' });
    await card.getByRole('textbox', { name: /^Scanner address/ }).fill(host!);
    await card.getByRole('textbox', { name: /^Scanner port/ }).fill(String(scanner.port));
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved. The till now reads the scanner this way.')).toBeVisible();

    // the till program connects to the scanner by itself, and the page says it is connected (it asks every few seconds)
    expect(await until(() => scanner.accepted.length > 0)).toBe(true);
    await expect(page.getByTestId('scanner-state')).toContainText('Reading the scanner: connected.', { timeout: 15_000 });

    // a code read by the scanner reaches the feed the cashier screens listen to
    const head = (await (await request.get('/till/scanner')).json()) as { seq: number; configured: boolean };
    expect(head.configured).toBe(true);
    scanner.accepted[0]!.write('5287000107945\r\n');
    const feed = await request.get(`/till/scans?after=${head.seq}&wait=10`, { timeout: 20_000 });
    expect(((await feed.json()) as { scans: { code: string }[] }).scans.map((s) => s.code)).toEqual(['5287000107945']);
  } finally {
    await scanner.close();
  }
});

test('only an admin can change the hardware: a cashier and an anonymous caller are refused, and nothing is saved', async ({ request }) => {
  const before = await (await request.get('/till/hardware')).json(); // reading is open on this PC: what is set now (the tests before this one set some)
  const cashier = await tokenOf(request, 'cashier', 'test-cashier-pass');
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const body = { printer: { transport: 'lan', host, port: 9100 } };
  expect((await request.put('/till/hardware', { data: body })).status()).toBe(401);
  const refused = await request.put('/till/hardware', { headers: as(cashier), data: body });
  expect(refused.status()).toBe(403);
  expect(((await refused.json()) as { code: string }).code).toBe('FORBIDDEN');
  for (const path of ['/till/hardware/printers', '/till/hardware/ports'])
    expect((await request.get(path, { headers: as(cashier) })).status()).toBe(403);
  expect((await request.post('/till/hardware/test-print', { headers: as(cashier), data: body })).status()).toBe(403);
  expect(await (await request.get('/till/hardware')).json()).toEqual(before); // nothing was changed
});
