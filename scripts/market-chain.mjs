// The online shop, against REAL servers (npm run test:market-chain). docs/22-marketplace.md.
//
// Starts a throwaway HQ, a branch server with stock and the marketplace as programs (own temp folder, free ports, 127.0.0.1 only), puts a tiny
// proxy in front of the marketplace that does what Apache does on the cloud server (`/shop/...` goes to the program with `/shop` taken off), then drives
// it in a real browser:
//   1. HQ's Online shop page: a link code is made, an area is added (a shop, a fee, a smallest order).
//   2. The marketplace program links to HQ with that code and pulls the catalog.
//   3. A customer on a phone-sized screen: chooses the area, sees only what the shop has, searches, fills a cart, creates an account, places an order.
//      The order is priced by HQ (not by the page), and what it holds back is gone from the catalog at once.
//   4. HQ's Online shop page shows the order. The customer cancels it and the stock is back.
//   5. Arabic turns the page right to left. No script or console error anywhere; the marketplace's log holds no password, phone number or token.
// It needs the Playwright browser the till's tests use (`npx playwright install chromium` in till/). About a minute. Not part of CI.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HQ_PASSWORD = 'market-chain-hq-password';
const BRANCH_PASSWORD = 'market-chain-branch-password';
const CUSTOMER = { name: 'Rima Haddad', phone: '03 456 789', password: 'my-secret-shop-password' };

const work = mkdtempSync(join(tmpdir(), 'market-chain-'));
const children = [];
const servers = [];
const checks = [];
const ok = (what) => {
  checks.push(what);
  console.log(`  ok  ${what}`);
};
const must = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  ok(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function npm(cwd, args, env = {}) {
  const r = spawnSync('npm', args, { cwd, env: { ...process.env, ALERT_WEBHOOK_URL: '', ...env }, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`npm ${args.join(' ')} failed in ${cwd}\n${(r.stderr || r.stdout || '').split('\n').slice(-12).join('\n')}`);
}
const freePort = () =>
  new Promise((done, fail) => {
    const s = net.createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
function start(name, cwd, env) {
  mkdirSync(join(work, 'logs'), { recursive: true });
  const log = openSync(join(work, 'logs', `${name}.log`), 'a');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd,
    env: { ...process.env, ALERT_WEBHOOK_URL: '', FORCE_COLOR: '0', HOST: '127.0.0.1', ...env },
    stdio: ['ignore', log, log],
  });
  children.push(child);
  return child;
}
const stopAll = () => {
  for (const s of servers) s.close();
  for (const c of children) {
    if (c.exitCode !== null) continue;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    else c.kill('SIGTERM');
  }
};
const logOf = (name) => {
  try {
    return readFileSync(join(work, 'logs', `${name}.log`), 'utf8');
  } catch {
    return '';
  }
};
const tail = (name) =>
  logOf(name)
    .split('\n')
    .filter((l) => l && !/"msg":"(incoming request|request completed)"/.test(l))
    .slice(-15)
    .join('\n');
async function waitUp(name, url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`${name} did not come up\n${tail(name)}`);
}
async function until(what, fn, tries = 40, every = 1000) {
  // The whole wait is bounded by the clock, not by the number of tries: a step that itself waits (a page that never shows what it expects) cannot stretch it.
  const deadline = Date.now() + tries * every + 15_000;
  let last = 'nothing yet';
  for (let i = 0; i < tries && Date.now() < deadline; i++) {
    // a step that throws while it waits (a page still loading) is just "not yet", but the reason is kept
    const r = await Promise.resolve(fn()).catch((e) => ((last = String(e?.message ?? e).split('\n')[0].slice(0, 160)), false));
    if (r) return r;
    await sleep(every);
  }
  throw new Error(`gave up waiting for: ${what} (last problem: ${last})`);
}
/** The pages of this run, so a failure can say what each one was showing. */
const pages = {};
let watchdog;
const json = async (method, url, { token, body } = {}) => {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

/** What Apache does on the cloud server: /shop/x goes to the program as /x. */
function shopProxy(target) {
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/shop/') && req.url !== '/shop') {
      res.writeHead(404).end('not the shop');
      return;
    }
    const path = req.url.slice('/shop'.length) || '/';
    const up = http.request({ host: '127.0.0.1', port: target, path, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${target}` } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  servers.push(server);
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));
}

async function main() {
  console.log('market chain: building the HQ screen and the storefront');
  npm(join(repo, 'cloud-hq'), ['run', 'build']);
  npm(join(repo, 'marketplace'), ['run', 'build']);
  npm(join(repo, 'till'), ['run', 'build']); // the shop's own till screens, for the fulfilment steps

  const hqDir = join(repo, 'cloud-hq');
  const brDir = join(repo, 'branch-server');
  const mkDir = join(repo, 'marketplace');
  for (const d of ['hq', 'branch', 'market']) mkdirSync(join(work, d), { recursive: true });
  const hqDb = join(work, 'hq', 'hq.db');
  const brDb = join(work, 'branch', 'pos.db');
  npm(hqDir, ['run', 'create-admin', '--', 'owner', HQ_PASSWORD], { DATABASE_PATH: hqDb });
  npm(brDir, ['run', 'create-admin', '--', 'admin', BRANCH_PASSWORD], { DATABASE_PATH: brDb });

  const [hqPort, brPort, mkPort] = [await freePort(), await freePort(), await freePort()];
  const HQ = `http://127.0.0.1:${hqPort}`;
  const BR = `http://127.0.0.1:${brPort}`;
  start('hq', hqDir, { PORT: String(hqPort), DATABASE_PATH: hqDb, UPLOADS_DIR: join(work, 'hq', 'uploads'), WEB_DIST: join(hqDir, 'web', 'dist') });
  start('branch', brDir, {
    PORT: String(brPort),
    DATABASE_PATH: brDb,
    UPLOADS_DIR: join(work, 'branch', 'uploads'),
    BACKUP_DIR: join(work, 'branch', 'backups'), // a run must never back up into a project folder
    JWT_SECRET: 'market-chain-secret-'.padEnd(40, 'x'),
    WEB_DIST: join(repo, 'till', 'web', 'dist'),
  });
  await waitUp('hq', `${HQ}/api/v1/healthz`);
  await waitUp('branch', `${BR}/api/v1/healthz`);
  ok('HQ and a branch server are running as programs');

  // ---- the chain: a rate, three products at HQ, a shop that connects and has stock
  const hqToken = (await json('POST', `${HQ}/api/v1/auth/login`, { body: { username: 'owner', password: HQ_PASSWORD } })).body.token;
  const hq = (method, path, body) => json(method, `${HQ}/api/v1${path}`, { token: hqToken, body });
  must((await hq('POST', '/exchange-rates', { rateLbpPerUsd: 90000 })).status === 201, 'HQ has an exchange rate');
  const product = async (name, priceMinor, currency) => (await hq('POST', '/products', { name, priceMinor, currency })).body.id;
  const [rice, tea, milk] = [await product('Rice 1kg', 10000, 'LBP'), await product('Tea box', 200, 'USD'), await product('Milk 1L', 15000, 'LBP')];
  const made = (await hq('POST', '/branches', { code: 'VER', name: 'Verdun', kind: 'sale' })).body;
  const brToken = (await json('POST', `${BR}/api/v1/auth/login`, { body: { username: 'admin', password: BRANCH_PASSWORD } })).body.accessToken;
  const connected = await json('POST', `${BR}/api/v1/sync/connect`, { token: brToken, body: { url: HQ, code: made.enrolCode } });
  must(connected.status === 200, `the shop connects to HQ (${connected.status})`);
  await until('the products to reach the shop', async () => (await json('GET', `${BR}/api/v1/stock?limit=50`, { token: brToken })).body?.data?.length >= 3);
  for (const [id, qty] of [
    [rice, '8'],
    [tea, '3'],
  ])
    must((await json('POST', `${BR}/api/v1/stock/adjustments`, { token: brToken, body: { productId: id, qtyDelta: qty, reason: 'first stock' } })).status === 201, `the shop has stock of product ${id}`);
  void milk; // no stock on purpose: it must not be offered online

  const { chromium } = createRequire(join(repo, 'till', 'package.json'))('@playwright/test');
  const browser = await chromium.launch();
  try {
    const problems = [];
    const watch = (page, who) => {
      pages[who] = page;
      page.setDefaultTimeout(10_000); // a click or a wait that cannot succeed fails in seconds, with a message, instead of holding the run for half a minute
      page.on('pageerror', (e) => (console.log(`  !! ${who} page error: ${e.message}`), problems.push(`${who}: ${e.message}`)));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/status of 4\d\d|status of 503/.test(m.text())) problems.push(`${who} console: ${m.text()}`);
      });
    };

    // ---- 1. HQ's Online shop page
    const staff = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
    watch(staff, 'HQ');
    await staff.goto(`${HQ}/`);
    await staff.getByLabel('Name').fill('owner');
    await staff.getByLabel('Password').fill(HQ_PASSWORD);
    await staff.getByRole('button', { name: 'Sign in' }).click();
    await staff.getByRole('link', { name: 'Online shop' }).click();
    await staff.waitForFunction(() => !document.querySelector('[data-testid=market-link-state]')?.textContent?.includes('Loading'), null, { timeout: 15000 });
    must((await staff.getByTestId('market-link-state').innerText()).includes('Not linked'), 'HQ says the online shop is not linked yet');
    await staff.getByRole('button', { name: 'Make a link code' }).click();
    const codeBox = staff.getByTestId('market-code');
    await codeBox.waitFor();
    const code = (await codeBox.locator('strong.code').innerText()).trim();
    must(code.length >= 8, 'HQ shows a one-time link code, once');

    await staff.getByLabel('Area name').fill('Verdun');
    await staff.getByLabel('Shop that delivers').selectOption({ label: 'Verdun' });
    await staff.getByLabel('Delivery fee (L.L.)').fill('50,000');
    await staff.getByLabel('Smallest order (L.L.)').fill('10,000');
    await staff.getByRole('button', { name: 'Add the area' }).click();
    await staff.getByTestId('zone-row').first().waitFor();
    must((await staff.getByTestId('zone-row').first().innerText()).includes('Verdun'), 'an area was added at HQ');

    // ---- 2. the marketplace links with that code and pulls the catalog
    start('market', mkDir, {
      PORT: String(mkPort),
      DATABASE_PATH: join(work, 'market', 'market.db'),
      HQ_URL: HQ,
      HQ_MARKET_CODE: code,
      PULL_SECONDS: '5',
      WEB_DIST: join(mkDir, 'web', 'dist'),
    });
    await waitUp('market', `http://127.0.0.1:${mkPort}/api/v1/healthz`);
    const shopPort = await shopProxy(mkPort);
    const SHOP = `http://127.0.0.1:${shopPort}/shop`;
    const zones = await until('the shop to know the area', async () => {
      const r = await json('GET', `${SHOP}/api/v1/zones`);
      return r.body?.data?.length ? r.body.data : null;
    });
    must(zones[0].name === 'Verdun' && zones[0].open === true, 'the marketplace linked to HQ and pulled the area, open (its shop has been heard from)');
    await staff.reload();
    await staff.getByRole('link', { name: 'Online shop' }).click();
    await until('HQ to say linked', async () => (await staff.getByTestId('market-link-state').innerText()).includes('Linked'), 10, 1000);
    ok('HQ now says the online shop is linked');

    // ---- 3. a customer on a phone
    const phone = await (
      await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    ).newPage();
    watch(phone, 'customer');
    await phone.goto(`${SHOP}/`);
    await phone.getByTestId('zone-choice').first().waitFor();
    await phone.getByTestId('zone-choice').first().click();
    const names = async () => (await phone.getByTestId('product-card').locator('.pname').allInnerTexts()).map((t) => t.trim());
    await until('the catalog to show', async () => (await names()).length > 0, 20, 1000);
    // stock reaches HQ, then the marketplace, within a few seconds
    await until('Rice and Tea to show', async () => {
      await phone.reload();
      const n = await names();
      return n.includes('Rice 1kg') && n.includes('Tea box');
    }, 20, 2000);
    must(!(await names()).includes('Milk 1L'), 'only what the shop has is offered (the product with no stock is not)');

    await phone.getByRole('searchbox').fill('ric');
    await until('the search', async () => (await names()).join() === 'Rice 1kg', 10, 500);
    ok('search narrows the list');
    await phone.getByRole('searchbox').fill('');
    await until('the full list again', async () => (await names()).length === 2, 10, 500);

    const card = (name) => phone.getByTestId('product-card').filter({ hasText: name });
    await card('Rice 1kg').getByTestId('add-to-cart').click();
    await card('Rice 1kg').getByRole('button', { name: 'One more' }).click();
    await card('Tea box').getByTestId('add-to-cart').click();
    must((await phone.getByTestId('cart-count').innerText()) === '2', 'the cart holds two products');
    await phone.getByTestId('cart-bar').click();
    await phone.getByTestId('cart-line').first().waitFor();
    must((await phone.getByTestId('cart-line').count()) === 2, 'the cart page lists both');
    must((await phone.getByTestId('estimate-goods').innerText()).includes('200,000'), 'the cart estimates 200,000 L.L. (rice 2 x 10,000 + tea 2 USD at 90,000)');

    await phone.getByTestId('to-checkout').click(); // not signed in: the sign-in page, then back to checkout
    await phone.getByTestId('auth-form').waitFor();
    await phone.getByRole('button', { name: 'New here? Create an account' }).click();
    await phone.getByLabel('Your name').fill(CUSTOMER.name);
    await phone.getByLabel('Phone number').fill(CUSTOMER.phone);
    await phone.getByLabel('Password').fill('short');
    await phone.getByRole('button', { name: 'Create the account' }).click();
    must((await phone.getByRole('alert').innerText()).includes('at least 8 characters'), 'a short password is refused in words');
    await phone.getByLabel('Password').fill(CUSTOMER.password);
    await phone.getByRole('button', { name: 'Create the account' }).click();
    await phone.getByTestId('place-order').waitFor();
    ok('creating the account returns to the checkout');

    await phone.getByTestId('address').fill('Verdun, Rachid Karami street, building 12');
    await phone.getByTestId('place-order').click();
    await phone.getByTestId('order-status').waitFor();
    must((await phone.getByTestId('order-status').innerText()).includes('Placed'), 'the order is placed');
    must((await phone.getByTestId('order-total').innerText()).includes('250,000'), 'HQ priced it: 200,000 goods + 50,000 delivery = 250,000 L.L.');
    must((await phone.getByTestId('order-lines').innerText()).includes('Rice 1kg × 2'), 'the order lists what was ordered');
    must((await phone.getByTestId('cart-count').count()) === 0, 'the cart is empty after ordering');

    const rice$ = async () => {
      const r = await json('GET', `${SHOP}/api/v1/catalog?zone=${zones[0].id}&q=rice`);
      return r.body.data[0]?.availableMilli;
    };
    must(await until('the order to hold stock back', async () => ((await rice$()) === 6000 ? true : null), 10, 700), 'the order holds 2 of the 8 packs back: 6 can still be ordered');

    // ---- 4. HQ sees it; the customer cancels; the stock is back
    await staff.reload();
    await staff.getByRole('link', { name: 'Online shop' }).click();
    const row = staff.getByTestId('order-row').first();
    await row.waitFor();
    const text = await row.innerText();
    must(text.includes(CUSTOMER.name) && text.includes('250,000') && text.includes('Placed'), 'HQ lists the order with the customer and its total');
    await row.getByRole('button', { name: 'Lines' }).click();
    await staff.getByTestId('order-detail').waitFor();
    must((await staff.getByTestId('order-detail').innerText()).includes('Rachid Karami'), 'HQ shows where to deliver');

    phone.once('dialog', (d) => void d.accept());
    await phone.getByTestId('cancel-order').click();
    await until('cancelled', async () => (await phone.getByTestId('order-status').innerText()).includes('Cancelled'), 10, 500);
    ok('the customer cancelled the order');
    must(await until('the stock to come back', async () => ((await rice$()) === 8000 ? true : null), 10, 700), 'cancelling gives the 2 packs back: 8 can be ordered again');

    // a sign-in can be ended and the account is private
    await phone.goto(`${SHOP}/orders`);
    await phone.getByTestId('order-link').first().waitFor();
    ok('the customer sees their own order history');

    // ---- 4b. the shop fulfils an order at its own till screen (docs/22 §9, P9b)
    // the customer orders again: 2 rice and 1 tea box
    await phone.goto(`${SHOP}/`);
    await until('the catalog again', async () => (await names()).length === 2, 20, 1000);
    await card('Rice 1kg').getByTestId('add-to-cart').click();
    await card('Rice 1kg').getByRole('button', { name: 'One more' }).click();
    await card('Tea box').getByTestId('add-to-cart').click();
    await phone.getByTestId('cart-bar').click();
    await phone.getByTestId('to-checkout').click();
    await phone.getByTestId('address').fill('Verdun, Rachid Karami street, building 12');
    await phone.getByTestId('place-order').click();
    await phone.getByTestId('order-status').waitFor();
    const orderUrl = phone.url();
    ok('the customer placed a second order');
    const customerSees = async (text) => {
      await phone.goto(orderUrl);
      await phone.getByTestId('order-status').waitFor();
      return (await phone.getByTestId('order-status').innerText()).includes(text);
    };

    // a driver: an HR employee with a sign-in (made through HQ's API here: the People page has its own browser test), made a driver for this shop on the Online shop page
    const FIRST = 'driver-first-password-1';
    const OWN = 'driver-own-password-2026';
    const employeeId = (await hq('POST', '/employees', { code: 'DRV1', name: 'Karim Driver', branchIds: [made.branch.id] })).body.id;
    must((await hq('POST', `/employees/${employeeId}/account`, { username: 'karim', password: FIRST })).status === 201, 'HQ made the driver an employee account');
    const firstToken = (await json('POST', `${HQ}/api/v1/auth/login`, { body: { username: 'karim', password: FIRST } })).body.token;
    must((await json('POST', `${HQ}/api/v1/auth/password`, { token: firstToken, body: { current: FIRST, password: OWN } })).status === 200, 'who chose their own password');
    await staff.reload();
    await staff.getByRole('link', { name: 'Online shop' }).click();
    await staff.getByLabel('Employee').selectOption({ label: 'Karim Driver (DRV1)' });
    await staff.getByLabel('Shop that he delivers for').selectOption({ label: 'Verdun' });
    await staff.getByRole('button', { name: 'Make a driver' }).click();
    await staff.getByTestId('driver-row').first().waitFor();
    must((await staff.getByTestId('driver-row').first().innerText()).includes('Karim Driver'), 'HQ made him a driver for the shop (on the Online shop page)');

    const till = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
    watch(till, 'till');
    await till.goto(`${BR}/login`);
    await till.getByLabel('Username').fill('admin');
    await till.getByLabel('Password').fill(BRANCH_PASSWORD);
    await till.getByRole('button', { name: 'Sign in' }).click();
    const openRegister = till.getByRole('button', { name: 'Open register' });
    await openRegister.or(till.getByTestId('checkout')).waitFor();
    if (await openRegister.isVisible()) {
      await till.getByLabel('Cash LBP').fill('0');
      await openRegister.click();
      await till.getByTestId('checkout').waitFor();
    }
    await till.goto(`${BR}/online-orders`);
    await until('the order to reach the shop', async () => {
      await till.reload();
      await till.getByTestId('online-order').or(till.getByText('No orders here.')).first().waitFor();
      return (await till.getByTestId('online-order').count()) > 0;
    }, 40, 2000);
    const orderCard = till.getByTestId('online-order').first();
    must((await orderCard.innerText()).includes(CUSTOMER.name) && (await orderCard.innerText()).includes('250,000'), 'the shop sees the order with the customer and the total');
    must(await till.getByTestId('new-orders').isVisible(), 'and is told a new order is waiting');

    await orderCard.getByRole('button', { name: 'Open the order' }).click();
    await till.getByRole('button', { name: 'Accept the order' }).click();
    await till.getByTestId('order-state').first().waitFor();
    await until('accepted', async () => (await till.getByRole('dialog').getByTestId('order-state').getAttribute('data-state')) === 'accepted', 10, 500);
    ok('the shop accepted the order (through HQ)');
    must(await until('the customer to see it accepted', async () => ((await customerSees('accepted')) ? true : null), 10, 1000), 'the customer sees: the shop has accepted your order');
    // the customer can no longer cancel it
    must((await phone.getByTestId('cancel-order').count()) === 0, 'and cannot cancel it any more');

    // pack: the shop has no tea box left to give (0): only the rice is charged
    await till.getByLabel('Quantity packed of Tea box').fill('0');
    await till.getByRole('button', { name: 'Packed: ready to go' }).click();
    await until('packed', async () => (await till.getByRole('dialog').getByTestId('order-state').getAttribute('data-state')) === 'ready', 10, 500);
    must((await till.getByTestId('order-to-pay').innerText()).includes('70,000'), 'packing without the tea box: to collect 70,000 (rice 20,000 + delivery 50,000)');
    await until('the customer to see the new total', async () => ((await customerSees('packed')) ? true : null), 15, 1000);
    must((await phone.getByTestId('order-total').innerText()).includes('70,000'), 'the customer sees 70,000 to pay, not 250,000');
    must((await phone.getByTestId('order-lines').innerText()).includes('not available'), 'and that the tea box is not included');

    await until('the shop to know its driver', async () => {
      await till.reload();
      await till.getByTestId('online-order').or(till.getByText('No orders here.')).first().waitFor();
      await till.getByTestId('online-order').first().getByRole('button', { name: 'Open the order' }).click();
      return (await till.getByTestId('dispatch-driver').locator('option').count()) > 1;
    }, 20, 2000);
    await till.getByTestId('dispatch-driver').selectOption({ label: 'Karim Driver' });
    await till.getByRole('button', { name: 'Send it out' }).click();
    await until('out for delivery', async () => (await till.getByRole('dialog').getByTestId('order-state').getAttribute('data-state')) === 'out_for_delivery', 10, 500);
    ok('the order is out for delivery');
    const stockOf = async (id) => (await json('GET', `${BR}/api/v1/stock?productId=${id}`, { token: brToken })).body.data[0].qty;
    must(String(await stockOf(rice)) === '6', 'the 2 rice left the shelf at dispatch: 6 left');
    must(String(await stockOf(tea)) === '3', 'the tea box was not packed, so it stays: 3');
    must(await until('the customer to see it on its way', async () => ((await customerSees('on its way')) ? true : null), 15, 1000), 'the customer sees: your order is on its way');

    must((await till.getByTestId('order-driver').innerText()).includes('Karim Driver'), 'the order shows who took it out');
    // the driver, on his phone, at HQ
    const driver = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true })).newPage();
    watch(driver, 'driver');
    await driver.goto(`${HQ}/`);
    await driver.getByLabel('Name').fill('karim');
    await driver.getByLabel('Password').fill(OWN);
    await driver.getByRole('button', { name: 'Sign in' }).click();
    await driver.getByTestId('driver-section').waitFor();
    await driver.getByTestId('driver-stop').first().waitFor();
    must((await driver.getByTestId('driver-stop').first().innerText()).includes('Rachid Karami'), 'the driver sees where to go');
    must((await driver.getByTestId('driver-collect').innerText()).includes('70,000'), 'and what to collect: 70,000');
    await driver.getByTestId('driver-delivered').click();
    await driver.getByTestId('driver-cash').fill('70,000');
    await driver.getByTestId('driver-confirm').click();
    await driver.getByTestId('driver-reported').waitFor();
    ok('the driver reported: delivered, 70,000 collected');
    // the shop sees the report but nothing has moved: the manager still settles
    await until('the report to reach the shop', async () => {
      await till.reload();
      await till.getByTestId('online-order').or(till.getByText('No orders here.')).first().waitFor();
      await till.getByTestId('online-order').first().getByRole('button', { name: 'Open the order' }).click();
      return (await till.getByTestId('driver-report').count()) > 0;
    }, 20, 2000);
    must((await till.getByTestId('driver-report').innerText()).includes('70,000'), 'the shop sees what the driver reported');
    const salesBefore = (await json('GET', `${BR}/api/v1/sales?limit=50`, { token: brToken })).body.data.length;
    must(salesBefore === 0 || !(await json('GET', `${BR}/api/v1/sales?limit=5`, { token: brToken })).body.data.some((x) => x.totalLbp === 70000), 'and no sale exists yet: a driver\'s report moves no money');
    // the manager counts 65,000 (5,000 short) and records the delivery
    await till.getByTestId('cash-input').fill('65,000');
    await till.getByTestId('deliver').click();
    await until('delivered', async () => (await till.getByRole('dialog').getByTestId('order-state').getAttribute('data-state')) === 'delivered', 10, 500);
    ok('the shop recorded the delivery: the cash became a sale');
    must((await till.getByTestId('cash-counted').innerText()).includes('65,000') && (await till.getByTestId('cash-counted').innerText()).includes('5,000'), 'the shortage is written down: counted 65,000, 5,000 short');
    await till.getByRole('button', { name: 'Close' }).click();
    await till.getByRole('tab', { name: 'Runs' }).click();
    await till.getByTestId('run').first().waitFor();
    const runText = await till.getByTestId('run').first().innerText();
    must(runText.includes('Karim Driver') && runText.includes('65,000') && runText.includes('70,000'), 'the Runs tab shows the driver, 70,000 due and 65,000 counted');
    const sales = (await json('GET', `${BR}/api/v1/sales?limit=5`, { token: brToken })).body.data;
    const online = sales.find((x) => x.totalLbp === 70000 && x.status === 'paid');
    must(!!online && online.paidLbp === 70000 && online.restLbp === 0, `a paid sale of 70,000 L.L. exists at the shop${online ? '' : ' (not found)'}`);
    must(String(await stockOf(rice)) === '6' && String(await stockOf(tea)) === '3', 'delivering did not take the goods off the shelf a second time');
    must(await until('the customer to see it delivered', async () => ((await customerSees('Delivered')) ? true : null), 15, 1000), 'the customer sees: delivered');
    await staff.reload();
    await staff.getByRole('link', { name: 'Online shop' }).click();
    await staff.getByTestId('order-row').first().waitFor();
    await until('HQ to show it delivered', async () => {
      await staff.reload();
      await staff.getByRole('link', { name: 'Online shop' }).click();
      await staff.getByTestId('order-row').first().waitFor();
      return (await staff.getByTestId('order-row').first().innerText()).includes('Delivered');
    }, 20, 1500);
    must((await staff.getByTestId('order-row').first().innerText()).includes('70,000'), 'HQ lists the order as delivered for 70,000');
    await staff.getByTestId('order-row').first().getByRole('button', { name: 'Lines' }).click();
    await staff.getByTestId('order-driver').waitFor();
    const driverText = await staff.getByTestId('order-driver').innerText();
    must(driverText.includes('Karim Driver') && driverText.includes('reported delivered') && driverText.includes('counted'), 'HQ shows the driver, what he reported and what the shop counted');

    // the customer changes their password in the storefront (P9d)
    await phone.goto(`${SHOP}/account`);
    await phone.getByTestId('password-form').waitFor();
    await phone.getByLabel('Current password').fill(CUSTOMER.password);
    await phone.getByLabel('New password').fill('my-new-shop-password');
    await phone.getByRole('button', { name: 'Change the password' }).click();
    await phone.getByText('Your password was changed').waitFor();
    ok('the customer changed their password (their other sign-ins end)');

    // ---- 5. Arabic, and a clean log
    await phone.getByTestId('lang-switch').click();
    must((await phone.evaluate(() => document.documentElement.dir)) === 'rtl', 'Arabic turns the page right to left');
    must((await phone.getByTestId('cart-link').innerText()).includes('السلة'), 'and the menu is in Arabic');
    await phone.getByTestId('lang-switch').click();

    must(problems.length === 0, `no script or console errors${problems.length ? `: ${problems.join(' | ')}` : ''}`);
    const log = logOf('market');
    must(!log.includes(CUSTOMER.password) && !log.includes('my-new-shop-password') && !log.includes('456 789') && !log.includes('456789'), 'the marketplace log holds no password or phone number');
    const token = await phone.evaluate(() => localStorage.getItem('shop.token'));
    must(!!token && !log.includes(token), 'nor the customer sign-in token');
    const hqLog = logOf('hq');
    must(!hqLog.includes(CUSTOMER.password) && !hqLog.includes(code), 'HQ’s log holds no password or link code');
  } finally {
    await browser.close();
  }
}

let failed = false;
// The whole run, however it is stuck, ends in ten minutes (the browser pages are read out first, by the failure path below).
watchdog = setTimeout(() => {
  console.error('\nWATCHDOG: the run took more than ten minutes');
  stopAll();
  process.exit(2);
}, 10 * 60_000);
try {
  await main();
} catch (e) {
  failed = true;
  for (const [who, page] of Object.entries(pages)) {
    try {
      const text = (await page.locator('body').innerText({ timeout: 3000 })).split('\n').join(' ').slice(0, 400);
      console.error(`\n--- ${who} page: ${page.url()}\n    ${text}`);
    } catch {
      console.error(`\n--- ${who} page: (closed or not readable)`);
    }
  }
  console.error(`\n${e instanceof Error ? e.message : e}\n\n--- HQ log\n${tail('hq')}\n--- branch log\n${tail('branch')}\n--- market log\n${tail('market')}`);
} finally {
  clearTimeout(watchdog);
  stopAll();
  await sleep(1500);
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* a log still held open: the system cleans the temp folder later */
  }
}
console.log(failed ? '\nmarket chain: FAILED' : `\nmarket chain: ${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
