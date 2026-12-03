# 23 · First run of a new branch server

**Status:** built and tested, 2026-12-03 (`npm run test:first-run`). Written for whoever installs a shop or changes the install experience. Read `docs/manuals/03-branch-server-installation.md` (what the installer does today) and `docs/12-sync-and-hq.md` §35 (how a branch joins a chain) first.

## 1. The problem

A fresh branch server has no accounts. Today the installer must run a command (`npm run create-admin`), then open the screens, then find Settings pages one by one: the shop's name (the server starts with **Darwish Market's** name, address and phone as defaults), the exchange rate, whether to join a chain, the tills, and the address the other PCs must use. Each step is documented but separate, and the order matters (a shop must join a chain **before** it has products, a till cannot be added until a chain accepts the branch).

## 2. The decision

**One first-run page**, `/first-run` in the till screens, that takes a fresh server from "no accounts" to "ready for its tills" in one flow:

1. **The admin.** Name, sign-in name and a password typed twice. This is the only step that works without a sign-in, so it has a guard (§3). The page signs the new admin in at once.
2. **The shop.** Name, address, phone and the receipt width (42 for 80 mm paper, 32 for 58 mm). This replaces the Darwish defaults. Name is required.
3. **Chain or alone.**
   - **Join a chain:** the join wizard of `docs/12` §35 (HQ's address, the request, the wait). The exchange rate comes from HQ.
   - **Work alone:** the exchange rate for today (whole lira per dollar).
4. **Ready.** What to do next: the address to give the other PCs (read from the server itself, with a plain warning if the server only answers on its own PC), **Add the tills**, **Add users**, **Backups**. A shop waiting for HQ is told that tills can be added as soon as HQ accepts.

The page keeps no state of its own. Each step does what its Settings page does (the same routes), so anything skipped can be done later from Settings, and a reload simply continues: a server with no accounts starts at step 1, a signed-in admin starts at step 2. A server that already has accounts sends everyone else to the sign-in page.

The sign-in page tells a visitor to a fresh server to open the first-run page (and does so by itself on the server PC).

## 3. The guard on the one open door

`POST /setup/admin` makes an admin with no sign-in, which is exactly what rule 19 says to be careful about. It works only when **all** of these hold, and answers the same refusal otherwise:

- **There are no accounts at all** (not "no admin": a row of any kind closes the door for good). Checked again inside the transaction, so two callers cannot both win.
- **The request comes from the server PC itself**: the connection's address is loopback (`127.0.0.1`, `::1`). The server never trusts a forwarded address (it has no proxy in front: `trustProxy` is off), and a request that carries `X-Forwarded-For` or `Forwarded` is refused, because it came through something else on the PC. A till on another PC reaches the server by its network address and is refused (`403 SETUP_FROM_SERVER_ONLY`).
- It is rate limited like the other sign-in doors, takes a small body, and the password is hashed (Argon2id) before the transaction opens.

`GET /setup/state` is the other open door: `{ needsSetup, fromThisPc }` and nothing else. After the first account exists it only ever says `needsSetup: false`.

Recovery stays as it was: a lost admin password is reset with the command (`create-admin`, same name), which also still works on a server with no accounts. The page never resets a password.

## 4. Network information (read only)

`GET /setup/network` (admin) tells the page what the installer needs to know without opening PowerShell: the port, whether the server answers other PCs (`HOST`) or only its own, whether it serves HTTPS, the PC's private network addresses with the address a till PC should type, and whether each address is in `ALLOWED_HOSTS` (the server refuses a name it does not list). It changes nothing: `service.env` is still the installer's file, and the page says exactly which line to change and that the server must be restarted.

## 5. What this does not do

- It does not install the Windows service or the scheduled tasks (`scripts/windows/install-service.ps1` still does). It does not edit `service.env`.
- It does not make HQ's first admin: HQ has its own `create-admin`.
- It does not replace the till's own setup page (`/setup`, docs/14 §7): that connects a **till PC** to a branch server; this one sets up the **branch server** itself.
- It does not decide who creates the shop's staff (`docs/QUESTIONS.md` #21): the Ready step links to Settings → Users.

## 6. Tests

- Branch integration (`tests/integration/setup.test.ts`): the state on a fresh and a used server; the admin is made once, with the shop's own audit row and no secret; a second caller gets `409 ALREADY_SET_UP`; a request from another address or with a forwarded header is refused; bad input refused; the new admin signs in; the open doors are exactly the two listed in the security test; the network answer needs an admin.
- Till browser test with answers mocked (`till/tests/e2e/first-run.spec.ts`): each step, the redirects, the warning when the server answers only locally.
- A real run (`npm run test:first-run`, `scripts/first-run-screens.mjs`): a fresh branch server as a program, a real browser walks the whole page (admin, shop, alone, rate, ready), the shop's name replaces the Darwish default on the till, and a second visit is refused.
