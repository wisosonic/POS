# 22 · The online shop (marketplace), first slice (P9a)

**Status:** P9a **built, tested and deployed on the cloud server 2026-12-01** (`https://<the HQ domain>/shop/`). This is P9a of `docs/PLAN-MULTI-BRANCH.md`: the storefront, customer accounts, delivery zones, availability and **placing** an order. Branch fulfilment (picking, dispatch, delivery, settlement as a real sale) is P9b and P9c and is **not** built: an order placed today waits at HQ, where staff can see it and the customer can cancel it.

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
- Settings (environment): `HQ_URL` (HQ's address; on the same server `http://127.0.0.1:4001`), `HQ_MARKET_CODE` (a one-time code traded for the token at start when there is none) or, better, `npm run link -- <code>` once (the token is kept in the database; `HQ_MARKET_TOKEN` overrides it), `DATABASE_PATH`, `PORT`, `HOST`, `ALLOWED_HOSTS` (its public names), `WEB_DIST` (default `web/dist`), `PICTURES_DIR`, `PULL_SECONDS` (default 60), `TRUST_PROXY=1` (behind Apache or another proxy) and `NODE_ENV=production` (switches the per-address limits on). The path the storefront lives under is not a setting of the program: it is the build's base (`VITE_BASE`, default `/shop/`), and the program sees paths with `/shop` already taken off by the proxy.
- `npm run test:market-chain` (`scripts/market-chain.mjs`): real HQ, a real branch with stock, the marketplace, and a browser: pick an area, add to the cart, sign up, place an order, see it at HQ, cancel it, and see the stock come back.

## 7. Moving to a sub-domain later

1. Point `shop.<the domain>` at the same server (or another one) and give it HTTPS.
2. Build the storefront with `VITE_BASE=/ npm run build --prefix marketplace` (the program itself needs no change).
3. Replace the `/shop` rule in Apache by a virtual host for the sub-domain, add the new name to `ALLOWED_HOSTS`.
4. Customers' sign-ins are kept in the browser per address: they sign in again once.

## 8. Next (not built)

Also not built, and decided to wait: opening hours and delivery slots, per-product hiding and online descriptions, a safety buffer per product, notices to the customer (SMS, e-mail, web push), CAPTCHA, a way for a customer to change their password or phone, and an order cancelled by the shop.


P9b branch fulfilment (HQ hands accepted orders to the branch by sync; pick, substitute, ready; settlement as a real cash sale with the order's locked prices; stock out at dispatch), P9c delivery (drivers, runs, cash settlement), P9d hardening (CAPTCHA, notifications, load test of the public site).
