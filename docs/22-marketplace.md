# 22 · The online shop (marketplace), first slice (P9a)

**Status:** P9a **built, tested and deployed on the cloud server 2026-12-01** (`https://<the HQ domain>/shop/`). This is P9a of `docs/PLAN-MULTI-BRANCH.md`: the storefront, customer accounts, delivery zones, availability and **placing** an order. Branch fulfilment (picking, dispatch, delivery, settlement as a real sale) is P9b and P9c and is **not** built: an order placed today waits at HQ, where staff can see it and the customer can cancel it.

**P9d (hardening) built and tested 2026-12-01** (§11, not deployed). **P9c (drivers and delivery runs) built and deployed 2026-12-01** (§10). **P9b (branch fulfilment) built and tested 2026-12-01** (§9): HQ hands an order to the shop that serves the area, the shop accepts, packs, sends it out and records the delivery (a cash sale) or the failure, at its own till screen **Online orders**. **Not deployed yet** (the cloud server has no branch to serve an order).

**What exists:** `marketplace/` (the program, the storefront, 36 tests), HQ's market module (`cloud-hq/src/modules/market`, migration `0024_online_shop.sql`, 18 tests) and HQ's **Online shop** page (docs/18), the real-servers run `npm run test:market-chain` (33 checks), and the packing, copy-check and `check-alone` support. **Live on the cloud server but not usable by customers yet:** HQ has no exchange rate, no shop and no delivery area there, so the storefront answers "The shop is not taking orders yet". To open it: set the rate, connect a shop, add an area (HQ screen: Exchange rate, Branches, Online shop).

## 1. Decisions

| Topic | Decision |
|---|---|
| Where it runs | Its own project (`marketplace/`), its own Node program and its own SQLite file. It is the only part the public reaches. It talks to **HQ only**, over a narrow API with its own token (`X-Market-Token`). HQ's staff routes and data are never reachable from the public. |
| For now (owner, 2026-12-01) | On the **same cloud server as HQ**, at `https://<the HQ domain>/shop`, until it has a sub-domain of its own. Apache sends `/shop/...` to the marketplace program (port 4002) and everything else to HQ (port 4001). Moving to a sub-domain is a configuration change (§7). |
| Customers | Phone number plus password (decision #11, no outside messaging service). A customer is one person by their **phone key** (`phoneKey`, as everywhere in the chain). Password: at least 8 characters, Argon2id. |
| Pay | Cash on delivery, recorded only. An order is **not** a sale: it touches no register and no customer balance until P9b/P9c settle it through `createSale`. Never credit. |
| Price | The server decides: HQ prices every line itself from the catalog price at the branch that will fulfil it (its own price if HQ set one, else the product's), converts USD at the current rate, adds the zone's delivery fee, and rounds the total like a till (5,000). The price is locked when the order is placed. |
| Stock | Online shows what the branch can supply: **on hand minus what open orders already reserve**. Placing an order reserves at that branch. Tills never block (rule 17): a shelf can be emptied by a till sale after an order was placed, so the picker may substitute or drop a line (P9b). Stock leaves the shelf **at dispatch** (decision #10, P9b). |
| Which branch | The customer chooses a **delivery zone** (a named area). A zone belongs to one sale branch, with a fee and a minimum order. Zones are entered by the owner at HQ (none seeded). |
| Stale branches | A branch HQ has not heard from for more than 10 minutes, or that is switched off, takes no new orders ("temporarily unavailable"). |

**Not in this slice (on purpose):** opening hours and delivery slots, per-product hiding and online descriptions, product-level safety buffers, SMS or e-mail notices, web push, CAPTCHA, the driver app, order handoff to the branch. Each is a later slice and is listed in `docs/PLAN-MULTI-BRANCH.md`.

## 2. The three parts

```
 customer's phone ──HTTPS──▶  /shop (Apache) ──▶ marketplace :4002 ──(X-Market-Token, HTTP)──▶ HQ :4001 /api/v1/market/*
   storefront (React PWA)        everything else ─▶ HQ :4001 (its own screen)
```

- **The storefront** (`marketplace/web`, Vite + React, English and Arabic, right to left): choose an area, browse and search, a cart kept in the browser, sign up or in, check out, see and cancel orders. Built with a base path (`/shop/` now, `/` on a sub-domain).
- **The marketplace server** (`marketplace/src`): the public API (`/api/v1`, all under `/shop/api/v1` for the customer), customer accounts, saved addresses, and a **read copy of the catalog** that it pulls from HQ every minute, so a crowd browsing never touches HQ. Orders are not stored here: it passes them to HQ and shows what HQ answers.
- **HQ's market module** (`cloud-hq/src/modules/market`): the narrow API for the marketplace, the zones, the orders, the reservation maths, and one screen page, **Online shop** (link code, zones, orders).

## 3. HQ's narrow API (`/api/v1/market/*`, header `X-Market-Token`)

| Call | What |
|---|---|
| `POST /market/enrol` `{code}` | **Open door** (rate limited, one-time code, 30 minutes). Trades the code for the market token, shown once, stored at HQ only as a hash. |
| `GET /market/feed` | The small things: the rate, rounding, sale branches that can take orders now, zones, categories. |
| `GET /market/products?after=&limit=` | A page of **published** products (active ones; no cost, supplier or stock alert): id, name, price and currency, each branch's own price where HQ set one, category, unit (and whether it can be sold in parts), picture, and `available`: per branch, what can be ordered now (thousandths, only above zero). |
| `GET /market/pictures/:name` | A product picture, by its content-made name. |
| `POST /market/orders` | Place an order (`Idempotency-Key`). Body: the customer (the marketplace's id, name, phone), zone, address text, note, lines. HQ re-checks everything in ONE transaction: zone and branch open, products published, unit rules, **availability** (else `409 NOT_ENOUGH_STOCK` naming the lines and what is left), the zone's minimum (`422 BELOW_MINIMUM`). Replaying the key returns the same order. |
| `GET /market/orders?customerId=` and `GET /market/orders/:id?customerId=` | A customer's own orders (another customer's is a 404). |
| `POST /market/orders/:id/cancel` | Cancels while the order is still `placed`. |

HQ staff (their own sign-in, not the market token): `GET /online/link`, `POST /online/link/code` (admin: a one-time code), `POST /online/link/revoke`; `GET/POST/PATCH /online/zones` (catalog or admin); `GET /online/orders`, `GET /online/orders/:id` (any staff).

## 4. Orders and reservations

`online_orders` (the order, with the rate, prices and totals it was placed at and the customer's name, phone and address as they were), `online_order_items` (name, quantity, unit price at the time, line total), `online_order_events` (append-only: `placed`, `cancelled`; P9b adds the rest). Statuses: `placed`, `cancelled` (P9b: `accepted`, `picking`, `ready`, `out_for_delivery`, `delivered`, `failed`).

**Reserved** = the sum of the lines of orders that are not finished (`cancelled`, `delivered`, `failed`) for that branch and product. **Available** = on hand (the sum of that branch's stock movements, as HQ already mirrors them) minus reserved; below zero counts as none. Cancelling releases at once, because nothing but the order's status says it is reserved.

The write happens in one HQ transaction (HQ's adapter runs transactions one at a time), so two customers cannot both take the last item.

## 5. Customer data is private

A customer's name, phone and address are kept in the marketplace's database (accounts, addresses) and on the order at HQ. They never go in a log line, an error, a URL, or to any outside service. The marketplace's open doors are exactly: the storefront's own files, `GET /healthz`, `GET /zones`, `GET /catalog`, `GET /categories`, `GET /pictures/:name`, `POST /auth/signup`, `POST /auth/login`: each rate limited per address, with a request size cap. Everything else asks for a customer's sign-in. A security test lists the routes and fails for any other that answers an anonymous request. A wrong phone or password gives one answer, and repeated failures lock that phone for a while.

## 6. Running it

**On the cloud server (done 2026-12-01):** the program runs from `/home1/iczhwfte/shop/app/marketplace` on port 4002, kept alive by `shop/run-shop.sh` (cron at reboot and every 15 minutes; restart: `touch /home1/iczhwfte/shop/restart.flag`), with `NODE_ENV=production`, `TRUST_PROXY=1`, `HQ_URL=http://127.0.0.1:4001`. Apache's `public_html/.htaccess` sends `/shop/...` to it (with `/shop` taken off) and everything else to HQ. It was linked once with `npm run link -- <code>` (the token is in its database). The manual for this is `docs/manuals/09-online-shop-installation.md`.


- `npm run dev --prefix marketplace` (the program on :4002) and `npm run dev --prefix marketplace/web` for the screen. `marketplace\run.bat` does both.
- Settings (environment): `HQ_URL` (HQ's address; on the same server `http://127.0.0.1:4001`), `HQ_MARKET_CODE` (a one-time code traded for the token at start when there is none) or, better, `npm run link -- <code>` once (the token is kept in the database; `HQ_MARKET_TOKEN` overrides it), `DATABASE_PATH` (or `DB_ENGINE`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL` to use PostgreSQL or MySQL/MariaDB: docs/25), `PORT`, `HOST`, `ALLOWED_HOSTS` (its public names), `WEB_DIST` (default `web/dist`), `PICTURES_DIR`, `PULL_SECONDS` (default 60), `BACKUP_DIR`, `BACKUP_COPY_DIR`, `BACKUP_PASSPHRASE`, `BACKUP_AT`, `BACKUP_KEEP` (the shop's own daily backup, `npm run backup` / `npm run restore`; docs/25 §5), `TRUST_PROXY=1` (behind Apache or another proxy) and `NODE_ENV=production` (switches the per-address limits on). The path the storefront lives under is not a setting of the program: it is the build's base (`VITE_BASE`, default `/shop/`), and the program sees paths with `/shop` already taken off by the proxy.
- `npm run test:market-chain` (`scripts/market-chain.mjs`): real HQ, a real branch with stock, the marketplace, and a browser: pick an area, add to the cart, sign up, place an order, see it at HQ, cancel it, and see the stock come back.

## 7. Moving to a sub-domain later

1. Point `shop.<the domain>` at the same server (or another one) and give it HTTPS.
2. Build the storefront with `VITE_BASE=/ npm run build --prefix marketplace` (the program itself needs no change).
3. Replace the `/shop` rule in Apache by a virtual host for the sub-domain, add the new name to `ALLOWED_HOSTS`.
4. Customers' sign-ins are kept in the browser per address: they sign in again once.

## 9. Branch fulfilment (P9b, built 2026-12-01)

```
 HQ: placed ──accept (the shop asks HQ)──▶ accepted ──pack──▶ ready ──dispatch──▶ out for delivery ──deliver──▶ delivered
        │                                      └──────────── reject (the shop) ───────────┘                └──fail──▶ failed
        └── the customer cancels (only while "placed") ──▶ cancelled
```

- **Where an order goes.** When HQ takes an order it writes the order and its lines to the change log for **the branch that serves the area only** (`online_orders`, `online_order_items`, HQ's id is the id at the shop: `DOWN_TABLES`). The shop pulls them like any change from HQ and its till screens refresh (`orders` topic of the ping).
- **Who owns what.** HQ owns the order and the **accept** decision. From then on the **shop** owns the steps and records each in `order_fulfilment` (append-only, one line per step per order, sent up like any fact: `SYNC_TABLES`, `CONTROLS`). HQ moves the order's `stage` along from those lines (`applyFulfilment`, never backwards, a repeated batch changes nothing). `online_orders.status` stays `placed` or `cancelled` ("still alive or not": SQLite cannot widen a CHECK, and the order has children); what a person sees is `cancelled` or the `stage`.
- **Accept is the one step that asks HQ first** (`POST /api/v1/sync/online-orders/:id/accept`, the branch's token). A customer cancelling and a shop accepting at the same moment are decided in ONE place, one after the other: a cancelled order cannot be accepted, an accepted order cannot be cancelled by the customer. If HQ cannot be reached the shop is told to try again; it is the only step that needs HQ at that moment.
- **Packing** (`POST /online-orders/:id/pack`): the manager types what was really put in the bag, per product: never more than ordered, `0` for "we did not have it", whole numbers for pieces, at least one product (if nothing can be supplied the shop **rejects** the order). The prices stay the ones the customer was quoted; the new total (the packed goods plus the delivery fee, rounded like a till, worked out by the same shared function HQ used) is stored in the `ready` line and shown to the customer as **to pay**. **No substitution** of one product for another yet.
- **Dispatch** (`/dispatch`): the goods leave the shelf: one `adjustment` movement per packed line (`ref_type 'online_order'`), cache and ledger together (decision #10: stock out at dispatch). Reserved stock at HQ is the live orders **not yet dispatched** (placed, accepted, ready); after dispatch the stock is really gone, so the shelf figure alone says what can be ordered.
- **Delivered** (`/deliver`, needs a till with an **open register**): `writeOnlineSale` (`branch-server/src/modules/sales/online.ts`, next to `createSale`) writes the cash sale in the SAME transaction as the step: the packed quantities at the quoted prices and the rate the customer saw, a **Delivery fee** line with no product and no stock, one **cash LBP payment** of the total into the open register (`bumpExpected`), notes `Online order #N`, the sale `idempotency_key` `online-order-N`, customer Walk-In, **never on account**. The sale's own stock movement would take the goods out twice, so a movement of the same size puts them back in the same step: the ledger shows them out once, at dispatch. No manager approval scope is needed (it was planned as `order`): the manager does the step themselves, signed in.
- **Failed** (`/fail`, a reason): the goods go back on the shelf (`adjustment`, `online_order`), no sale. **Rejected** (`/reject`, a reason; before dispatch): HQ says "cancelled by the shop" and the stock is free; nothing had left the shelf.
- **Routes at the branch** (manager and admin; all audited): `GET /online-orders?state=open|new|accepted|ready|out_for_delivery|delivered|failed|cancelled`, `GET /online-orders/:id`, `POST /online-orders/:id/accept|pack|dispatch|deliver|fail|reject`. A stock branch gets no orders (only sale branches have areas).
- **Screens.** The till's **Online orders** page (Shop menu, manager and up): the open orders newest first with a banner for new ones, tabs for delivered, failed and cancelled, and an order dialog whose buttons follow the state. HQ's **Online shop** page lists every order with its state, what is to be collected, and the sale. The customer's order page shows the state in words, what was packed ("not available, not included"), the total to pay, and offers **Cancel** only while it is `placed`.
- **Not built:** substituting a product, a receipt printed for the delivered sale, a notice to the customer, a customer's rating, HQ taking over an order a shop leaves for hours. (Drivers and runs: §10.)

## 10. Drivers and delivery runs (P9c, built 2026-12-01)

- **A driver is an HR employee** (`employees`, with the self-service sign-in they already have: `employee_accounts`) whom an admin makes a driver for **one sale branch** (`drivers`, HQ's Online shop page; `POST /online/drivers`, `PATCH /online/drivers/:id` to switch off). No new role and no new account system. The shop receives its drivers (`drivers`, a down table sent only to that branch).
- **The shop decides who takes what.** At the till screen the manager sends a packed order out with a driver, or ticks several packed orders and sends them out **together as one run** (`POST /online-orders/runs`, `{ orderIds, driverId? }`): one `delivery_runs` row, each order linked in `delivery_run_orders`, every order must be packed (if one is not, none leaves), the driver must be one of this shop's and switched on. Stock leaves at dispatch as in §9. The driver and the run travel up in the `dispatched` step, and HQ keeps them on the order (`driver_id`, `run_id`). A run with nobody named still works (the manager records the outcome themselves).
- **The driver only reports.** On his phone he signs in at HQ with his employee account and sees a **My deliveries** section (the same page as his payslips): what is out with him now and what he reported in the last two days, with where to go (a call link and a maps link), and what to collect. For each order **one** report: **Delivered, cash collected** (the cash he took, in whole lira) or **Could not deliver** (a reason). `GET /driver/orders`, `POST /driver/orders/:id/report`; another driver's order is simply not found; a second report is refused; a report is `driver_reports` (append-only), sent down to the shop. It moves **no stock and no money**: the HQ audit says who and what, never the customer's address or phone.
- **The manager settles at the shop.** The order shows what the driver reported; the manager counts the cash, types **what they counted** (nothing typed = as due) and records the delivery: the sale is for what was **due** (§9), and the count is written in the `delivered` step (`cashCountedLbp`, `varianceLbp` = counted minus due, negative when short), shown on the order, in the run, and at HQ. The till's own count at closing shows the same shortage. A report of "could not deliver" is settled with **Delivery failed** (stock back, no sale). The manager can still settle an order whatever the driver said or did not say.
- **Runs screen.** The till's **Online orders → Runs** tab lists the latest runs: the driver, each order's state and report, the cash due, the cash counted and the difference; a run is **Settled** when every order is. `GET /online-orders/runs`; `GET /drivers` gives the shop's drivers with how many orders each has out.
- **No-shows.** A phone with **3 failed deliveries in the last 90 days** is told to call the shop (`422 TOO_MANY_FAILED_DELIVERIES`) when it tries to order: cash on delivery needs someone at the door. The phone is the person's phone key (any way of writing it); older failures stop counting.
- **Tables.** HQ migration `0026` (`drivers`, `driver_reports`, columns on `online_orders`), branch migration `0032` (`drivers`, `driver_reports` down; `delivery_runs`, `delivery_run_orders` local). Sync: `DOWN_TABLES` gain `drivers` and `driver_reports`; no new up table.
- **Not built:** a driver's live location, route planning, paying a driver per delivery, a customer's view of who is coming, a driver settling his cash at a later time (the manager counts when he hands it over), a driver working for two shops.

## 11. Hardening (P9d, built 2026-12-01)

**The public door, reviewed.** The shop is the only part the public reaches, so every open route was walked through; what it does now:

| Risk | What stops it |
|---|---|
| Robots making accounts by the thousand | A **proof-of-work puzzle** on sign-up instead of a CAPTCHA: no outside service, nothing about the customer sent anywhere (`modules/security/pow.ts`, `GET /auth/challenge`). The shop signs a random puzzle (id, expiry, difficulty `POW_BITS`, default 16 bits: about a second on a phone), the browser finds the number, the shop checks it with one hash. A puzzle works **once**, for five minutes; a forged, edited, easier, expired or reused one is refused (`422 CHALLENGE_FAILED`). `POW_BITS=0` turns it off |
| Guessing passwords | Five wrong tries lock a phone for ten minutes; a wrong phone and a wrong password get the same answer and cost the same time; sign-in is limited to 20 a minute per address |
| One address flooding | A default limit of 600 requests a minute per address on everything, and tighter limits on each open door (sign-up 10 an hour, sign-in 20 a minute, a password change 10 a minute); bodies are small (4 KB on the doors, 32 KB for an order). Behind a proxy it needs `TRUST_PROXY=1` or every customer looks like one address |
| Sign-ins piling up | A customer keeps at most **10** sign-ins; expired ones are removed whenever a new one is made; **changing the password** (`POST /me/password`, the current one is needed) ends every other sign-in and lifts a lock |
| Cash-on-delivery abuse | A customer or a phone may have at most **5 live orders** at once (`MAX_OPEN_ORDERS` at HQ; `422 TOO_MANY_OPEN_ORDERS`); a phone with 3 failed deliveries in 90 days is sent to the phone (§10); one item is limited to 100 per order (`QUANTITY_TOO_LARGE`) |
| Reading traffic | In production the shop sends `Strict-Transport-Security` and a permissions policy; the API is never cached, framed or loadable; the pictures folder serves only content-named files |
| Secrets in logs | The real-servers runs grep the program's and HQ's logs for passwords, phone numbers, addresses, tokens and codes (none) |
| Known dependencies | `npm audit` for the shop and HQ: 0 vulnerabilities (re-run it before each release) |

**Known and accepted:** sign-up says "this phone number already has an account" (a person can learn a number is registered; the sign-up limit makes harvesting slow); sign-in tokens live in the browser's `localStorage` (the page's policy allows no foreign script); a **real CAPTCHA** service is not used on purpose (customer data would go to an outside company: decide with the owner if the puzzle ever proves too weak).

**Notices without any outside service** (decision #11: no SMS, no e-mail, no push provider). The customer's order page asks again every 20 seconds while the order is on its way, and, if the customer allows it (*Tell me when my order changes*), the browser says when the state changes: both happen inside the page. At the shop, the till's menu shows how many new orders are waiting, and the browser tab's title carries the number (`(3) Market POS`). **Not built:** a message when the page is closed (needs web push, a provider), SMS, e-mail.

**Reports.** HQ's **Online shop** page has a report for any period (the days orders were placed): orders placed, delivered, failed, cancelled by the customer and by the shop, sales collected, average order, average minutes from order to delivery, how much of what was ordered was packed, the cash difference at settlement, and a table by shop, by area and by driver (`GET /online/reports?from=&to=`, any HQ staff; nothing in it names a customer).

**Load test** (`npm run test:market-load`, `scripts/market-load.mjs`, real HQ, branch and shop, about two minutes): 60 customers sign up at once, 25 people browse 750 requests, 60 customers order a scarce item (40 in stock) with every order sent twice at the same moment, then 150 mixed orders with retries. It checks and enforces: no server error, **exactly 40 orders for 40 items** (nobody oversold, a double tap is one order, a retry returns the same order), every figure HQ priced equals the catalog's, HQ holds exactly the orders made, no password or address in the log. The numbers from the run on the development PC (HQ, a branch, the shop and the script on ONE machine): sign-up p95 about 1.1 s (password hashing), browsing p50 87 ms and p95 276 ms, the double-tapped order burst p95 about 2.2 s (sixty at once, one at a time through HQ's single writer), mixed orders p95 about 0.5 s. A real server will do better; the figures are a floor to compare later runs with, not a promise.

## 8. Next (not built)

Also not built, and decided to wait: opening hours and delivery slots, per-product hiding and online descriptions, a safety buffer per product, notices to the customer (SMS, e-mail, web push), CAPTCHA, a way for a customer to change their password or phone, and a way for the customer to rate or message the shop.


P9b to P9d are built (§9 to §11). A later slice: (drivers, runs, cash settlement), P9d hardening (CAPTCHA, notifications, load test of the public site).
