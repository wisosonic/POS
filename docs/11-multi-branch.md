# 11 · Multi-branch, HR and online marketplace

Status: **design, approved 2026-11-23, now built phase by phase (updated 2026-12-03).** Several tills per branch (P1), the HQ server and sync (P2 to P4), shared customers, transfers and central buying (P5), HR and payroll (P6), the stress lab, the till backend and the online shop with drivers (P9a to P9d) are built and tested; what is not built or not run on real machines is in `docs/PLAN-MULTI-BRANCH.md` (Progress) and `docs/17-chain-rollout.md`. `CLAUDE.md` rule 16 and `docs/04`, `docs/06`, `docs/07` describe the system as it is now. **This page is the original design and is kept as the record of why; where something was later decided differently it carries a dated note** (for example the sales queue and the live stream, below). Details of what was built are in `docs/12` to `docs/22`.

## 1. Goal

Grow from one till on one PC to a chain: 8,000+ products, 5-10 branches (about 50 tills), several cashiers selling at once in each branch, many employees (with shifts, attendance, payroll and payslips), and an online shop where customers order and **pay on delivery**.

## 2. Decisions from the owner

| Topic | Decision |
|---|---|
| Topology | **Hybrid:** one server per branch (a branch sells while HQ is away; its tills do not sell while their own branch server is away, see docs/14) + one cloud HQ server. Both run on the dev machine first (different ports and data folders), moved to real machines later. |
| Sync | Automatic, both directions, **the moment the connection is restored**; resumes where it stopped. |
| Catalog | Central. Per-branch stock and price overrides. Transfers between branches. |
| Customer credit | One shared balance across branches. |
| Database | **SQLite everywhere for now**, built portable so any server (HQ or branch) can move to PostgreSQL later. |
| HR | Accounts, roles, branch assignment, **shifts, attendance (PIN on a till or kiosk page), payroll (monthly, daily, hourly), payslips (employee self-service + HR print)**. NSSF and tax are configurable dated rules. |
| Marketplace | Responsive website (PWA, English + Arabic) first. Cash on delivery, recorded only. Nearest branch by delivery zone. Online shows only what the branch has and reserves stock. Own drivers, tracked. |

## 3. Architecture

```
 HQ staff ──▶  Cloud HQ (cloud-hq)  ◀── Customer phone (storefront PWA) / Driver phone (driver PWA)
               catalog, prices, users, rates, transfers, reports,
               online orders, HR and payroll, change feed, customer balance authority
                  ▲ pull changes (HTTPS, branch-initiated)      ▲ push facts (batched, idempotent)
        ┌─────────┴────────────┐                     ┌──────────┴───────────┐
        │ Branch A server      │                     │ Branch B server      │  ... up to 10
        │ branch-server + SQLite    │                     └──────────────────────┘
        │ + sync agent         │
        └──▲────▲────▲─────────┘
   LAN/SSE │    │    │
        Till 1  Till 2 Till N  (browser PWA + print agent for the USB receipt printer)
```

- Sync is **branch-initiated** (no inbound port at a shop).
- Tills talk only to their branch server over the LAN and never need the internet.
- The same `branch-server` runs as a branch server (`MODE=branch`). `cloud-hq` is the HQ.
- The public online shop runs **only on the cloud side**.

### 3.1 Who owns which data (no two writers for the same thing)

| Owner | Data | Direction |
|---|---|---|
| HQ | products, categories, brands, units, suppliers, base prices, branch price overrides, exchange rates, payment methods, users/roles/branch assignment, settings, barcode uniqueness, employees, rosters, pay data | HQ → branch (change feed). Salary data is **never** sent to a branch. |
| Branch | sales, items, payments, returns, register sessions and balances, cash movements, expenses, stock movements, stocktakes, purchases received, audit, attendance punches | branch → HQ (append-only facts) |
| Branch, read by HQ | stock levels (derived from the branch's movements) | branch → HQ |
| Online orders | placed and routed at HQ; after a branch accepts, the branch owns fulfilment | both, one writer per state |
| Two-party | stock transfers (ship at A, receive at B) | via HQ |
| HQ authority | shared customer balance; a payment at any branch is allocated oldest-sale-first at HQ | both |

Facts are **never edited by sync**, only inserted once (dedupe key). Rule 4 (append-only), 2 (server decides totals), 3 (one transaction per sale), 6 (idempotency) and 9 (rate snapshot) stay.

### 3.2 Identity and numbering
- Branch facts keep local integer ids. HQ keys them by `(branch_id, local_id)` plus `client_sale_id` (a UUID) as the dedupe key.
- HQ-owned entities get HQ ids; branches store those ids as their own.
- Receipt `ref` is per branch (unique `(branch_id, ref)`, printed like `B2-004711`). Counters are scoped by branch.

### 3.3 Sync protocol
- **Down:** HQ writes append to `change_log(seq, entity, entity_id, op, payload, version)`. The branch calls `GET /sync/changes?cursor=&limit=500`, applies a page in one transaction, stores the cursor. Paginated and resumable.
- **Up:** the branch writes a `sync_outbox` row **in the same transaction** as the fact. The agent sends batches (≤ 200) to `POST /sync/facts`; HQ inserts idempotently and acknowledges the highest contiguous seq.
- **Reconnect:** while offline the agent probes `GET /sync/ping` (every few seconds, backing off to ~30 s). The first success starts a full catch-up: push the backlog oldest first, then pull everything since the cursor. Sync uses its own short transactions and never blocks a sale.
- **Enrolment:** a one-time code from HQ is exchanged for a revocable branch credential (stored hashed). HQ refuses facts for another branch.
- **Health:** each branch reports lag and last sync; HQ flags a silent branch.
- A branch holds replicated users, so cashiers sign in offline; manager approvals stay local (rule 20). *Note 2026-12-03: sign-in is a JWT issued by the branch server and the till does not sell while that server is away (docs/14); "offline" here means offline from HQ.*

### 3.4 Several cashiers in one branch
- `terminals` table; a terminal's identity comes from enrolment, not from a client-sent `'T1'`.
- One open register session per terminal (the index exists already). Remove the "one till" logic in `registers/service.ts` and `registers/routes.ts`.
- `defaultWarehouseId()` becomes "the terminal's branch warehouse".
- SSE pushes price, stock, rate and low-stock changes to every till. *Superseded 2026-11-27: the stream was removed; tills ask `GET /ping` (docs/14).*
- **Printing:** each till PC runs a small **print agent** (localhost, ESC/POS to the spooler and drawer). The reprint/DUPLICATE/drawer rules stay on the server (rule 7 and the pitfall list).
- Heavy reports run on a read-only connection or worker, so they never delay sales.

## 4. Database portability

Goal: changing a server's engine is `DB_ENGINE=sqlite|postgres` plus a one-time copy, with no change to business code.

1. One **async `Db` adapter** (`one`, `all`, `run`, `tx`); drivers `sqlite` (now) and `postgres` (P8). Only driver folders may import a database library (ESLint rule with a shrinking allow-list).
2. **Transactions:** the SQLite driver runs `tx()` one at a time behind an async mutex (same guarantee as `BEGIN IMMEDIATE`). This replaces "no `await` inside a money transaction" once the adapter is in. Code that must not race uses unique constraints with handled conflicts, atomic `UPDATE x = x + ?`, `ON CONFLICT`, and `RETURNING`, so it is also correct on PostgreSQL.
3. **Portable SQL subset:** `RETURNING` (not `lastInsertRowid`), `ON CONFLICT` (not `INSERT OR`), timestamps written by the application as ISO-8601 UTC text (no `strftime`/`now()` defaults), integers for money, quantities and minutes, 0/1 booleans, lower-cased usernames (no `COLLATE NOCASE`), no `WITHOUT ROWID`.
4. **Behind interfaces with two implementations:** product search (FTS5 / `pg_trgm`), backup and restore, append-only triggers.
5. **Migrations per dialect** (`migrations/sqlite`, `migrations/postgres`), with a schema-parity test.
6. **Move tool** `db:move` copies with ids preserved, resets sequences, runs the invariant checks on the target, and refuses to switch if any differ. Works for HQ and for a branch.

## 5. HR

Salary data lives **only at HQ**. Branches get name, code, attendance credential hash and the day's roster, and send up punches.

- **Employee ≠ user.** `employees` (code, name, branches, hire/end, pay profile, optional `user_id`).
- **Rosters and leave** are HQ-owned and edited at HQ (no offline roster edits).
- **Attendance punches** are append-only branch facts. A mistake is fixed by an adjustment row with a reason and an approver.
- **Attendance PIN** can only punch in/out; separate from the till PIN, rate-limited, locked out like a login. A punch outside the roster window is flagged, not blocked.
- **Time is integer minutes, rates are integers, multipliers are basis points.** Pay calculation is a pure function in `branch-server/shared/src/payroll.ts`.
- **Pay profiles** (monthly, daily, hourly; LBP or USD; overtime multiplier) and **payroll rules** (NSSF, tax brackets, rounding) are **dated settings**, never hard-coded.
- **Payroll run:** draft → calculated → approved → paid → **locked** (triggers make it immutable). It refuses to calculate while a branch's attendance has not synced up to the period end. Each payslip stores the rule versions and the exchange rate it used. Invariant: `net = Σ earnings − Σ deductions`.
- **Privacy:** new roles `hr_manager` and `payroll`; a branch manager sees attendance and roster, **never salaries**; an employee sees only their own payslips. Every payslip view and run change is audited; amounts never go into log lines (rule 21). A payslip is an HTML page that the browser prints or saves as PDF (Arabic renders).

## 6. Online marketplace

- **Order lifecycle** (append-only `order_events`): placed → accepted → picking → ready → out for delivery → delivered | failed | cancelled. A customer may cancel only before picking.
- **An order is not a sale.** At delivery settlement the branch records the real sale through `createSale` (server totals, one transaction, idempotent, cash, current register session), tagged `channel='online'` with the order id. A failed or cancelled delivery creates **no sale**. Online cash on delivery is never credit, so rule 15's invariant is untouched.
- **Prices are locked at order time** and honoured at settlement through a new single-use approval scope **`order`** (one order, its total, consumed inside the transaction).
- **Delivery fee** is a no-stock catalog item.
- **Driver cash:** a delivery run groups orders for one driver; the branch counts the cash at settlement and a variance is recorded.
- **Availability:** `on_hand − reserved − safety_buffer`; items at 0 or below are not orderable online. Placing an order reserves stock at the routed branch; reservations are released on cancel/fail and consumed by the settlement sale. A branch silent for longer than a threshold stops taking new orders. Tills still never block (rule 17).
- **Zones:** HQ-owned delivery zones (named areas first): branch, fee, minimum order, hours, orders per slot.
- **Public door:** catalog browse, zone check, sign-up/login, place order, order status. These are open routes **by design**; rule 19's allow-list grows on purpose, with a separate rate limit, size caps and abuse checks. They read a published catalog read model (no costs or suppliers). Order placement is idempotent.
- **COD abuse:** a no-show counter, optional limits after failed deliveries, a minimum order per zone.
- **Drivers** use a phone PWA against HQ (they are outside the shop LAN); HQ relays to the branch by sync.

## 7. Phases

| Phase | Content |
|---|---|
| P0 | This document, `CLAUDE.md` rule changes, open questions |
| P1 | Portability foundation, then multi-terminal branch server (SQLite, no cloud) |
| P2 | Sync foundation, `cloud-hq`, automatic reconnect |
| P3 | HQ-owned data down: catalog, price overrides, users, rates |
| P4 | Branch facts up, consolidated HQ reports, reconciliation |
| P5 | Shared customers, transfers, central purchasing |
| P6 | HR: attendance, payroll engine, payslips and self-service |
| P9 | Online marketplace: storefront, branch fulfilment, delivery, hardening |
| P8 | Move to PostgreSQL |
| P7 | Operations and cut-over (branch #1 = today's till) |

Details, files and tests per phase are in the approved plan (`docs/plan.md` will get a matching section when P1 starts).

## 8. The five deployable projects (decided 2026-11-24)

One repository, five things that are installed or hosted separately. They share `branch-server/shared` (money, pricing, receipts) and `branch-server/core` (database, sync), so the rules cannot drift.

| # | Project | Runs on | Has | Talks to |
|---|---|---|---|---|
| 1 | **Till** (`till/web` screens, `till/agent`) | each till PC | The cashier's screens. A **thin local agent**: printer, cash drawer, scale, and a queue of sales waiting for the branch server. *(Superseded 2026-11-27: there is no sales queue; the agent keeps only the one sale in doubt and a read-only copy of the items, and the till stops selling while the branch server is away, docs/14.)* | Branch server only, over the local network (plain HTTP) |
| 2 | **Branch server** (`branch-server/`, with the branch dashboard to come) | a server in the branch's server room | The one authority for the branch: totals, registers, approvals, stock, customers' balances here. Manager screens and monitoring. | The tills (LAN) and HQ (HTTPS, branch-initiated) |
| 3 | **Cloud HQ** (`cloud-hq/`, with its monitoring screens to come) | cloud | Collects every branch's data, owns the catalog, prices, users, rates; monitoring of all branches; hands online orders to the right branch. | The branch servers and the marketplace server |
| 4 | **Marketplace** (`marketplace/`) | cloud, separate from HQ | The public site and its API: browse a published catalog, sign up, order. Nothing else of HQ is reachable from the internet. | HQ only, over a narrow API |
| 5 | **Mobile app** (`mobile-app/`) | customers' phones | The same ordering as the storefront. | The marketplace API (a driver app can follow the same way) |

**The till does not decide a sale.** Totals, approvals, the register, credit and idempotency stay in the branch server (rules 2, 3, 6, 20). The till keeps the one sale that was in flight when the link dropped in a journal on its own disk and sends it again with the same key until the branch server answers (docs/14 §4.3): until the branch server accepts it, it is not in the system, and no new sale is taken. While the branch server is unreachable a till does not sell at all (docs/14). A full sales engine with its own database on every till was rejected: two sources of truth and conflicts to merge, for little gain.

**Mapping from today's code:** `till/web` is split by role into the till screens and the branch manager screens (the till build stays small and offline-first); the print agent grows into the till agent; `branch-server` and `cloud-hq` keep their names until the rename is worth its churn. The marketplace is its own server instead of public routes inside HQ (this replaces the P9a placement in the plan), so the only internet-facing part is isolated from HQ's data.

**Order of work:** the split is a re-organisation, done in steps after P2c/P2d so that sync keeps moving: first the till agent role (queue and devices), then splitting the web app by role, then the marketplace server when P9 starts.

### 8.1 Each project runs alone, on its own machine (requirement, 2026-11-24)

At the end, every project can be put on a separate machine and run there, with nothing but its own settings pointing at the next one:

| Project | Needs to run | Its one setting about the others | Where that setting is edited |
|---|---|---|---|
| Till | its own folder, Node | the **branch server address** (IP or name, port) | the till's **Settings** page |
| Branch server | its own folder, Node, its database | the **HQ address** (a URL) and the one-time code | the branch dashboard's **Settings > HQ** page |
| Cloud HQ | its own folder, Node, its database | none (branches connect to it) | its own admin screens |
| Marketplace | its own folder, Node | the HQ address | its configuration (no screen for customers) |

Rules that keep this true: (1) a project's code imports only from `packages/*`, never from another app (a lint rule enforces it); (2) every project starts with one command in its own folder and needs only its own settings (environment variables or its settings page), with a documented default; (3) a project that cannot reach the next one keeps working as far as it can (the till queues, the branch sells, HQ simply waits) and says so on screen; (4) one "run alone" test per project starts it in an empty folder, with nothing else running, and proves it answers.

**How the till reaches the branch server (decided with this requirement).** The till PC runs the **till agent**, which is a small local server: it serves the till's screens from the till PC itself, passes the screens' calls on to the branch server at the address in its settings (including the ping), holds the queue of sales that could not be delivered, and drives the printer and drawer. The browser only ever talks to the agent on its own PC, so it stays on one address: the sign-in cookie, the till's device token header and the Content-Security-Policy (`connect-src 'self'`, rule 22) are unchanged, and no cross-origin permission is needed on the branch server. A side benefit: the till screens still load when the branch server is down, and the queue keeps working. The cost: the agent must be running on the till PC (it already has to be, for the printer). The address is kept in the agent's own settings file; the till's Settings page reads and changes it through the agent and has a "Test connection" button.

**Order of the split, revised:** step 2 the till agent becomes that local server (serves the till build, passes calls through to the configured branch server, holds the queue, Settings page for the branch server address); step 3 the web app is split in two builds, the till screens and the branch dashboard, from shared components; the branch dashboard gets the Settings > HQ page (connect, status, disconnect: the API exists); step 4 the independence rules above (lint rule, per-project start command and settings, run-alone tests, one deployment page per machine in `docs/07-operations.md`); step 5 rename `branch-server` to `apps/branch`.

### 8.2 The repository has five project folders (decided 2026-11-24)

```
POS/
  till/            the till: its screens, its local agent (printer, drawer, queue, passes calls to the branch server), tests, docs
  branch-server/   the branch's server and the branch dashboard (manager screens), tests, docs; data/ and backups/ at run time (not in git)
  cloud-hq/        the HQ server and its monitoring screens, tests, docs
  marketplace/     the shop server and the storefront, tests, docs
  mobile-app/      the customers' app, tests, docs
  docs/            the design of the whole system (these documents)
  scripts/         install and development scripts for the whole system
  docs/PLAN-MULTI-BRANCH.md, CLAUDE.md, docs/QUESTIONS.md
```

There is **no shared library folder**: each project is complete in itself (its own `package.json`, its own `node_modules`, its own tests) and can be copied to another machine on its own. Code that more than one project needs (money, pricing and receipt rules; the sync contract; the database layer) is **copied into each project that needs it**, from one master copy, and a check keeps the copies identical:

- The master copy of each shared module lives in the project that is its authority: money, pricing and receipts and the database layer in `branch-server/`; the sync contract in `branch-server/` too (HQ copies it). `scripts/sync-shared.mjs` copies a master into the projects that use it, into a folder named `shared/` marked "generated: do not edit here".
- A test in every project, and one in CI, fails if a copy differs from its master. This keeps rule 12 (client and server cannot drift) true without a shared folder. Editing a copy by hand is the one thing that is not allowed.
- A change to a shared module is made in the master, copied by the script, and every project's tests are run.

**Tests that need several projects at once** (HQ and two branches, the till through to the branch server) cannot import one project from another any more. They start each project as a real process with its own start command and its own empty data folder, and talk to it over HTTP, which is also exactly the "run alone" proof. They live in `cloud-hq/tests/system/` (HQ is the hub) and are slower than today's in-process ones.

**How it gets there (revised order, replaces §8.1's last paragraph):** (a) restructure: move the old `apps/*` and `packages/*` into the five folders, put each project's tests and docs inside it, generate the shared copies, fix every path and script, all suites green; (b) the till agent becomes the local server with the branch-server Settings page; (c) the web app is split into the till build and the branch dashboard, with Settings > HQ; (d) the independence checks (lint rule, run-alone tests, process-based system tests, one deployment page per machine); then P3.

### 8.3 Where the restructure stands (2026-11-24)

Done (step a): the code is in `branch-server/`, `cloud-hq/`, `till/` (the screens in `till/web`, the agent in `till/agent`); each has its own `package.json`, its own `node_modules` (`npm run setup` installs all four, or `npm install` in one project), its own TypeScript and test configuration, and its own tests. Inside a project, `core/` and `shared/` are small local packages (npm workspaces of that project only). The master of `shared/` is `branch-server/shared`; `till/shared` is a copy; `cloud-hq/core` is HQ's own copy of the database plumbing; `till/agent/src/printer.ts` is the agent's copy of the printer driver.

Step (b) is done, see §8.4. Still to do, and known to be short of the goal: (1) the web app is still ONE app in `till/web` (the manager screens are in it); the branch server serves `till/web/dist`, so a branch server machine still needs that build until step c; (2) the tests that need two projects (`cloud-hq/tests/system`, `till/agent/tests/system`) import the other project's code directly: they become process-based in step d; (3) the check that the copies match their master is written (`scripts/check-copies.mjs`, `npm run check:copies`, in CI; 2026-11-29); (4) `marketplace/` and `mobile-app/` are placeholders; (5) the legacy import tools are still inside `branch-server` (`src/etl`, `src/cli/rehearse.ts`) and the old data (`POSDB.sql`, `Uploads/`, the old `data/`) are still at the top, to move to `legacy/`.

### 8.4 The till's own server (step b, 2026-11-24)

The till PC runs one small Node program, `till/agent/src/tillServer.ts` (`npm run serve --prefix till`; it listens on `127.0.0.1:8080`, `PORT` and `HOST` change that). It imports nothing from another project, and holds no business data except a **read-only copy of the products and their prices** in its own SQLite file (`catalog.db`, docs/14 §4). It does these things:

1. **Serves the till screens** (`till/web/dist`, or `WEB_DIST`) with the same security headers as the branch server (`script-src 'self'`), hashed files cached for good, the page never cached, and a page address answered with the app. Nothing outside the built folder can be read, however the address is written.
2. **Passes the screens' calls to the branch server** (`/api/...`, `/uploads/...`, and so the ping and the agent's long waits) at the address saved in this till's settings, and gives the answer back unchanged: status, body, cookie. It decides nothing, so totals, prices, stock and sign-in remain the branch server's job. It strips the browser's `Origin` and `Referer` (they name the till; the till server has already checked them) and sends the branch server's own name in `Host`. A screen that closes (or a stream that ends) makes it let go of the branch server at once. A branch server that does not answer the connection within 5 seconds (`connectTimeoutMs`) is reported, not waited for.
3. **Keeps the one setting a till needs: the branch server's address** in `till.json` in `TILL_DATA_DIR` (default `./data`), written whole or not at all. `BRANCH_SERVER_URL` gives the first address; a saved one wins. Routes (this PC only, except `/till/health`): `GET /till/config`, `PUT /till/config` `{ branchServer }` (accepts `192.168.1.10:3000` or a full http(s) address; refuses a path, a user name, another scheme, and the till's own address), `POST /till/test` (asks `GET /api/v1/healthz` of the address given or the saved one and answers `{ ok, ms }` or a reason: `REFUSED`, `TIMEOUT`, `UNKNOWN_NAME`, `HOST_NOT_ALLOWED`, `BAD_ANSWER`).

**Failure marks.** When the till server itself cannot reach the branch server it answers 502 `BRANCH_UNREACHABLE` (or 503 `BRANCH_NOT_CONFIGURED` when no address is saved) **with the header `X-Till-Proxy-Error`**. `till/web/src/lib/api.ts` treats that header as "offline" (`ApiError` status 0), so a sale still goes to the queue and nobody is signed out. A real answer from the branch server is never marked, even a 503.

**Who may talk to it.** It listens on this PC only by default. It answers only to this PC's own names (plus `ALLOWED_HOSTS`), refuses another website's `Origin`, and the settings routes refuse any caller that is not on this PC. It has no sign-in of its own (it holds no data). **Open decision:** whether changing the address should need a manager's password (`docs/QUESTIONS.md` #18); today anyone at the till PC can.

**Settings page.** *Settings → Branch server* (admin) and `/connection`, which opens **without signing in** and is offered by the sign-in screen when the branch server cannot be reached. It shows the saved address, tests it (*Test connection*) and saves it (the screens then start again, because what they knew came from the old server). When the app is served by a branch server directly (the old way, and `npm run dev`) there is no till server and the page says so.

**The branch server must accept the address the till uses.** The till connects to the branch server's address, so that name must be in the branch server's `ALLOWED_HOSTS` (`HOST_NOT_ALLOWED` otherwise; the test button says so).

**Done and tested:** `till/agent/tests/till-server.test.ts` (22), `till/web/tests/till-connection.test.ts`, and the `production-build` browser project now runs the built app through the till server in front of a branch server that serves no screens (a whole shift, the cookie, the policy, the offline start, the new page). `scripts/check-alone.mjs` starts the till alone.

**Not done yet:** the print agent is still a separate command (`print-agent run`); there is no Windows service or startup script for `serve` (only for the print agent); the branch server still serves `till/web/dist` for the old way of working, until step c; not run on a real till PC.

### 8.4a Planned change to the till (2026-11-27)

The till will stop selling while the branch server is unreachable, learn of changes by a **ping** instead of the live-update stream, and its Node backend will keep the **copy of the items on disk**, with sign-in staying on the branch server (JWT). Design and build order: `docs/14-connection-and-till-backend.md`. Built (all six steps); §8.4 describes the till as it is today.

### 8.5 The sandbox chain test (2026-11-25)

`npm run test:sandbox` (`scripts/sandbox-chain.mjs`, about two minutes, needs the internet for `npm ci`) is the proof that the projects really are separate. It copies `cloud-hq/`, `branch-server/` and `till/` (without `node_modules`, tests, data or build output) into their own folders under the system temp folder, the way they would be carried to their own machines (`hq/`, `branch-a/`, `branch-b/` (a second copy of the branch server), `till/`), runs `npm ci` in each alone, builds the till, then starts HQ, two branch servers and the till's own server, each from its own sandbox with its own data folder and its own ports (4101, 3101, 3102, 8101). Nothing in it touches the repo's folders. The sync loop runs at its real pace (10 s).

It then drives the shop the way people would, through the till's address only where a till is involved: the till is given its branch server's address through its own settings; both branches connect to HQ with one-time codes; a rate set at HQ reaches both branches and the till; the admin signs in through the till, adds a till and enrols the device, adds a cashier and a product; the cashier opens the register and sells, and the same sale sent twice is one sale; HQ ends up holding exactly what the branch holds (the `/sync/verify` fingerprint of every synced table); branch B sells too and has a sale with the same id as branch A's, which HQ keeps apart; HQ is stopped, the till keeps selling, HQ comes back and both branches catch up with nothing lost or doubled; the branch server is stopped, the till answers with its own marked 502 and says it was refused, and sells again when the branch server is back; the till serves its screens and a sale shows in the ping that reaches a screen through it.

**Result, first run: 14 of 14 steps passed (97 s).** It had already shown one thing: it failed first on my own harness, not on a project. **What it does not cover:** only one till (branch B sells without one, in the single-till mode; later runs and the stress lab, docs/20, cover many tills); no browser (the screens are served and the calls made over HTTP, not clicked); no printer; no HTTPS; no sales queue (the sale in doubt is kept by the till program, docs/14); everything is on one machine and one network, so a slow or lossy link, a firewall or a changed address is not tried. `--keep` leaves the sandboxes and their logs for a look; the old `cross-project` tests (`cloud-hq/tests/system`, `till/agent/tests/system`) still import the branch server's code and are not yet replaced by this.

## 9. Risks

- **Customer balance offline:** a branch may extend credit against a stale balance (no credit limit by decision); it reconciles on sync and shows "as of last sync".
- **Late sales into closed sessions:** facts keep their own session id and are never re-attributed.
- **Voids and deletes** (rule 4 exception) are shipped as events so HQ reverses stock and balances the same way.
- **Clock drift:** HQ stores both received time and event time.
- **Oversell online:** reservations, a safety buffer, substitutions and a stale-branch cutoff; shortages are reported.
- **Stock leaves at settlement, not dispatch** (open question 10).
- **Public attack surface:** the cloud site is the first internet-facing part; it gets a security review before launch.
- **Payroll is legal-grade:** the first run is checked against the accountant's figures before anyone is paid from it.
- **SQLite at HQ is a stopgap:** one writer for ingest, reports and HQ users. Fine for 5-10 branches early on; the adapter keeps the move to PostgreSQL cheap.
- **Portability drift:** SQLite is forgiving and PostgreSQL is strict. Mitigated by the portable-SQL rules and the schema-parity test.

**The stress lab (2026-11-30, `docs/20-stress-lab.md`).** A sixth folder, `stress-lab/`, is a tool that starts HQ and several branch servers as programs and simulates a large chain's traffic against them; it imports nothing from the other projects (it keeps its own `shared/` copy, covered by `npm run check:copies`) and is the one project that cannot run alone.
