# 23 · First run of a new branch server

**Status:** built and tested, 2026-12-03 (`npm run test:first-run`). Written for whoever installs a shop or changes the install experience. Read `docs/manuals/03-branch-server-installation.md` (what the installer does today) and `docs/12-sync-and-hq.md` §35 (how a branch joins a chain) first.

## 1. The problem (the branch server; HQ is §7)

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

## 3a. Choosing the database on the page (2026-12-07, docs/25)

Above the admin form the page shows **which database this server keeps its data in** (SQLite in a file, by default) and a button **Use PostgreSQL or MySQL instead**. It asks for the program (PostgreSQL, or MySQL/MariaDB), the server address, the port (empty = the usual one), the database name, the user name, the password and whether the connection is encrypted. **Test the connection** says plainly whether it connected and whether the database is **empty**; **Use this database** is on only after a passing test of an empty database (a changed field clears the result). The database itself is not created by the page: the person makes an empty one first.

Three more open doors, narrow like the admin one: `GET /setup/database` (what is in use, no password, and only to this PC while there are no accounts), `POST /setup/database/test` and `POST /setup/database`. All three need **no accounts at all** and a **request from the server PC** (the same `fromThisPc`), are rate limited and take a 4 KB body. `POST /setup/database` tests again, refuses a database that has tables (`409 DATABASE_NOT_EMPTY`), writes `database.json` beside the database file (the same settings as `DB_ENGINE`, `DB_HOST`..., read at the next start only if `DB_ENGINE` is not set in the environment; written readable by its owner only), answers `202 { restarting: true }` and asks the server to restart (exit code 75; the launchers and the Windows task start it again). The page waits, and then carries on from the new, empty database, which has no accounts, so the admin step follows.

The password goes to the server and **never comes back**: no answer, log line or error holds it (a connection error has it replaced by `***`). **The way back:** delete `database.json` (and the empty database) and start again; a server that cannot reach the database named in it stops at start with a message naming the file. Tests: `branch-server/tests/integration/setup-database.test.ts` (real servers when the throwaway ones are up) and `npm run test:first-run-db` (a real browser, a real fresh server restarted on exit 75, a real database server). **HQ's first-run page chooses its database the same way** (below).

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

## 7. HQ's first run (2026-12-03)

HQ had the same gap: its first admin was made with a command (`npm run create-admin --prefix cloud-hq`), then the rate and the first branches by hand. It gets the same kind of page, `/first-run` in the HQ screen, with the differences that HQ is **on the internet**.

**Three steps:**

1. **The owner's account:** name, sign-in name (3 to 40 letters, digits, dot, dash or underscore, made lower case like every HQ name) and a password of **at least 12 characters** (HQ's rule for every account) typed twice. The owner is an admin who does **not** have to choose another password, and is signed in at once.
2. **The chain's exchange rate** (whole lira; the same rule as the Exchange rate page). It can be left for **Later**: HQ works without it, but shops show no dollar prices and the online shop shows no prices until one exists.
3. **Ready:** whether HQ is making backups, said plainly (not configured, not encrypted, no second copy, or fine), then links to bring the shops in (Branches: a shop asks to join and an admin accepts, `docs/12` §35), load the products (Import) and add the other people (Staff). It reminds the installer that shops use HQ's **public** address, not the one used on this page.

**The guard (same shape as §3, stricter in one way that matters).** `GET /setup/state` and `POST /setup/admin` are two open doors that work only while `hq_users` is **empty** (any row, even a switched-off one, closes the door for good; checked again in the transaction) and only for a **loopback connection with no `X-Forwarded-For`, `Forwarded` or `X-Real-IP` header**, judged from the socket and never from `req.ip` (HQ can trust a proxy, which would make `req.ip` the forwarded address). A TLS proxy in front of HQ adds those headers, so **the public address is refused by design** (`403 SETUP_FROM_HQ_MACHINE_ONLY`): the first account is made on the HQ machine at `http://127.0.0.1:4000/first-run`, or through an SSH tunnel to that port (the tunnel's far end connects from the machine itself, with nothing forwarded), or with the command. Rate limited (5 a minute), 4 KB body, the password hashed before the transaction, and the audit row's actor is `first-run` with no secret in it. A lost password is still reset with the command, on the machine.

**Not done:** it does not configure backups (it only says whether they are), install HQ, or edit its settings file; and the screen cannot make the first account from a browser on another computer: that is the point.

**Tests:** `cloud-hq/tests/setup.test.ts` (the state; another machine and each forwarded header refused; bad input; made once, signs in, hash only, audited as `first-run`; a second attempt refused even when the only account is switched off; four simultaneous callers make one), the open-door allow-list in `cloud-hq/tests/hq.test.ts`, browser `cloud-hq/tests/e2e/first-run.spec.ts` (the server's answers mocked), and `npm run test:first-run-hq` (`scripts/first-run-hq-screens.mjs`: a real fresh HQ and a real browser, including a request with a proxy header refused by the real server).

### HQ chooses its database too (2026-12-07)

HQ's first-run page (`cloud-hq/web/src/pages/DatabaseChoice.tsx`, above the owner's form) works exactly like the branch server's, with HQ's own wording and the same three open doors in `cloud-hq/src/modules/setup/routes.ts`: `GET /setup/database`, `POST /setup/database/test`, `POST /setup/database`. The gates are HQ's: **no `hq_users` at all** and a connection **from the HQ machine** (`fromThisMachine`: the socket's loopback address, nothing forwarded, so the public address is refused with `403 SETUP_FROM_HQ_MACHINE_ONLY`). The choice is `database.json` beside HQ's database file, read by `loadCentralConfig` only when `DB_ENGINE` is not set (the environment and `hq.env` win). HQ then stops with exit code 75 (`requestRestart`, new in `buildCentral`) and its launcher starts it again: `cloud-hq/scripts/run-dev.mjs` restarts on 75, and the Windows task restarts HQ whenever it stops (`run-server.ps1`). The password never comes back. Tests: `cloud-hq/tests/setup-database.test.ts` (real servers when up) and `npm run test:first-run-db-hq` (a real browser, a real fresh HQ, a real database server; 10 checks, passed on PostgreSQL).
