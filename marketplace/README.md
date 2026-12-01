# Marketplace: the online shop

The online shop: the part customers reach from their phones. A small program of its own, separate from HQ, that talks to HQ **only**, over HQ's narrow `/api/v1/market/*` API with its own token. Customers order and pay in cash on delivery. Design and reasons: [`docs/22-marketplace.md`](../docs/22-marketplace.md). Installing it: [`docs/manuals/09-online-shop-installation.md`](../docs/manuals/09-online-shop-installation.md).

**State (2026-12-01):** P9a is built and deployed: the storefront (English and Arabic, phone first), customer accounts (phone and password), a read copy of HQ's published catalog, placing and cancelling an order. **Not built:** picking and delivering an order (P9b, P9c), notices to the customer, opening hours, CAPTCHA.

```
web/      the storefront (Vite + React). Built into web/dist and served by the program. The base path is the build's: VITE_BASE (default /shop/)
src/      the program: the public API (/api/v1), accounts, the catalog copy pulled from HQ, orders passed to HQ
core/     COPY of the database layer (a subset of branch-server/core)
shared/   COPY of branch-server/shared (the phone key, money)
tests/    the program against a fake HQ; the open doors; Arabic
```

Each project folder runs alone (`npm install`, then `npm run build`, then `npm start`).

```
npm run dev                    # the program on :4002, watching (needs HQ: HQ_URL, default http://127.0.0.1:4000)
npm run dev --prefix web       # the storefront on :5175 (/shop/), forwarding /shop/api to the program
run.bat                        # both, in one terminal (Windows)
npm run link -- <code>         # once: trade a one-time code from HQ's Online shop page for the program's token
npm test                       # 36 tests, no HQ needed (a fake one is started)
npm run build                  # the storefront into web/dist
```

At the top of the repo: `npm run test:market` runs the tests, `npm run test:market-chain` drives a REAL HQ, a branch with stock and this program in a browser.

**Rules that matter here** (the reasons are in `CLAUDE.md`): HQ prices and checks every order, this program only passes it on; a customer's name, phone and address never go in a log or an error; every route asks for a sign-in except the seven listed in `tests/security.test.ts`; never write an absolute `/path` in the storefront (it lives under a base path); `core/` and `shared/` are copies (`npm run check:copies` at the top).
