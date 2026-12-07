# 09 · Installing the online shop

**Written for:** the installer, working on the machine that will run the online shop. The online shop is what customers open on their phones to order groceries (pay in cash on delivery). It is a small program of its own that talks only to HQ.

**Time:** about an hour once HQ is running.

**Status of this manual:** what is described here was done and checked on the **Linux cloud server** that runs HQ today (the example in Part 8 is that server, word for word). The program is plain Node.js, so it runs on Windows too, but **there is no Windows install script for it yet** and it has **not** been installed on a Windows machine: on Windows use Parts 2 to 5 by hand and keep it running with the same tool you used for HQ. Nobody has yet ordered anything through the shop in real life: the first real order is the test of Part 7. The shop's own side (accepting, packing, delivering at the till screen) has been tried with real servers on one PC, not at a real shop.

## Part 1 · What you need

- **HQ is already installed and reachable** ([manual 2](02-hq-installation.md)), with a **backup passphrase** chosen and its admin account working.
- **At least one shop connected to HQ** ([manual 3](03-branch-server-installation.md)), because an order is delivered by a shop. A **stock branch** (a warehouse) cannot deliver.
- **The exchange rate set at HQ** (HQ screen → **Exchange rate**). Without it the shop cannot show prices in lira and stays closed.
- **Node.js 22 or newer** on the machine that will run the shop (the same machine as HQ is fine, and is what is done today).
- **HTTPS.** Customers' passwords and phone numbers travel to the shop, so it must be reached over HTTPS, never plain HTTP. If HQ is already behind HTTPS, use the same name (Part 5).
- The folder `marketplace`, packed with `npm run pack:project -- marketplace D:\transfer` (see the [index](README.md), section 4).

## Part 2 · Put the program on the machine

1. Copy the packed folder `marketplace` to the machine, for example `C:\POS-app\marketplace` (or `/home/<user>/shop/app/marketplace` on Linux).
2. In that folder:

   ```
   npm install
   npm run build
   ```

   **You should see:** `added … packages`, then `built in …` and a new folder `web\dist`. `npm install` needs the internet. If it tries to build a native module and fails (shared hosting without a compiler), use `npm install --ignore-scripts`, which uses the ready-made files.

## Part 3 · Tell HQ about the shop (the link)

The program proves who it is to HQ with a token that HQ gives it once.

1. On the HQ screen, sign in as an **admin**, open **Online shop**, press **Make a link code**. A code is shown **once** and works for 30 minutes. Do not close the page before you have used it.
2. On the shop machine, in the `marketplace` folder, with HQ's address (on the same machine HQ is `http://127.0.0.1:<its port>`, otherwise its public `https://…` name):

   ```
   set HQ_URL=http://127.0.0.1:4000
   set DATABASE_PATH=C:\POS-app\shop-data\market.db
   npm run link -- <the code>
   ```

   (On Linux use `export HQ_URL=… DATABASE_PATH=…` instead of `set`.) **You should see:** `Linked to http://…`. A wrong, used or expired code says so; make a new one.
3. The HQ page now says **Linked. Last heard …**. **Unlink the online shop** on that page (admin) switches the shop off at once.

## Part 4 · Open the shop for ordering (at HQ)

1. **Delivery areas:** HQ screen → **Online shop** → **Add an area**: its name (what the customer will pick, for example `Hamra`), **the shop that delivers**, the **delivery fee** and the **smallest order**, in whole lira. Add one for each part of town the shops serve. Customers cannot order until there is at least one.
2. A shop takes online orders only while **HQ has heard from it in the last 10 minutes**. A shop with its power or internet off shows as "Not taking orders right now".
3. What customers can order is what the shop **has** (stock minus what open online orders already hold back), at **that shop's price** if HQ set one, else the product's price. Retired products are not offered. Stock never blocks the shop's own tills; it only limits the online shop.

## Part 5 · Run it and publish it

1. **Settings** (environment variables) for the program:

   | Variable | What it is | Example |
   |---|---|---|
   | `HQ_URL` | HQ's address | `http://127.0.0.1:4000` |
   | `DATABASE_PATH` | the shop's own database file (keep it on a disk that is backed up) | `C:\POS-app\shop-data\market.db` |
   | `PORT` | the port the program listens on (this machine only) | `4002` |
   | `ALLOWED_HOSTS` | the public name(s) of the shop, comma separated | `hq.yourshop.com` |
   | `NODE_ENV` | set to `production` so the per-address limits are on | `production` |
   | `TRUST_PROXY` | `1` when a web server or proxy (Apache, IIS, nginx) sits in front | `1` |
   | `POW_BITS` | how hard the sign-up check is (the "not a robot" puzzle solved in the customer's browser; 16 is about a second on a phone, 0 switches it off) | `16` |

2. **Start it:** `npm start` in the `marketplace` folder. **You should see** a line `Server listening at http://127.0.0.1:4002`. Check: open `http://127.0.0.1:4002/api/v1/healthz` and see `{"status":"ok"}`.
3. **Publish it under the address customers use.** For now the shop lives **under a path of HQ's own name**, `https://hq.yourshop.com/shop/`: the web server must send everything under `/shop/` to the program **with `/shop` taken off** (so `/shop/api/v1/zones` arrives as `/api/v1/zones`), and everything else to HQ as before. An Apache example is in Part 8. The storefront was built for this path; to serve it from the top of its own sub-domain instead, see Part 9.
4. **Keep it running** after a restart or a crash, the way HQ is kept running (a Windows service, or a small supervisor script with a restart switch on a Linux host: Part 8).

HQ's own setting for the online shop: `MAX_OPEN_ORDERS` (default 5): how many orders one customer or phone may have on their way at once.

## Part 6 · Back it up

The shop's database holds customers' accounts and addresses. Back up `market.db` together with HQ's backups, **with the program stopped, or with SQLite's own backup tool** (never copy the file while the program runs). Orders are kept at HQ and are covered by HQ's backups. There is no tool of its own for this yet.

## Part 7 · Prove it (do this before telling anyone)

1. On a phone (not on the server): open `https://hq.yourshop.com/shop/`. **You should see** "Where should we deliver?" and your area.
2. Choose the area, add a product that the shop has, **Create an account** (a real phone number you own), place an order.
3. **You should see** the order page with the **total**, delivery fee included, rounded to 5,000 lira. On HQ's **Online shop** page the order appears with your name and what you asked for.
4. **Cancel the order** on the phone. The state says **Cancelled** and the product can be ordered again.
5. Switch the language (**العربية**): the page turns right to left.
6. Only now give the address to customers.

8. **The shop's side.** At the shop that serves the area, sign in as a manager and open **Online orders** (Shop menu): the order you just placed (if you did not cancel it; place another) is there. Walk it through **Accept the order**, **Packed: ready to go**, **Send it out** and **Delivered** at a till with an open register (to try a driver too: HQ, **Online shop**, **Make a driver** for an HR employee who has a sign-in; choose him when you send the order out; sign in as him on a phone at HQ, **My deliveries**, report it; then count the cash at the till), as in [manual 7](07-manager-guide.md), part 4b, and watch the phone's order page change at each step. Check the shop's **Sales** for the cash sale. This needs the shop connected to HQ and its software at the same version as HQ.

**What the shop does NOT do yet:** the customer is not sent a message when the state changes (they see it on the order page), no substituting a product, no live location or route planning for drivers, no opening hours, and a customer cannot change their password. Say so to the owner before opening the shop.

## Part 8 · The example that is running today (Linux, Apache)

This is the layout on the cloud server (HostGator shared hosting, no administrator rights). Use it as a model.

- Node.js 24 in `/home1/<user>/nodejs24`; HQ in `/home1/<user>/hq-test` (port 4001); the shop in `/home1/<user>/shop` with `app/marketplace` (the program), `data/market.db` and `logs/shop.log`.
- `shop/run-shop.sh` keeps the program running: it takes a lock so only one copy runs, starts `node --import tsx src/index.ts` with the settings above, and restarts it when the file `shop/restart.flag` appears. **To restart the shop: `touch /home1/<user>/shop/restart.flag`.** After a new version is unpacked and built, restart it the same way.
- Cron (`crontab`) starts the supervisor **at reboot and every 15 minutes** (the host allows no more often); a second copy exits at once.
- Apache `public_html/.htaccess`:

  ```
  RewriteEngine On
  RewriteRule ^\.well-known/ - [L]
  RewriteRule ^cgi-bin/ - [L]
  RewriteRule ^shop$ /shop/ [R=301,L]
  RewriteRule ^shop/(.*)$ http://127.0.0.1:4002/$1 [P,L]
  RewriteRule ^(.*)$ http://127.0.0.1:4001/$1 [P,L]
  ```

- A new version: pack, upload and unpack over `app/marketplace`, `npm install --ignore-scripts`, `npm run build`, then restart as above.

## Part 9 · Moving to a sub-domain later

1. Point `shop.yourshop.com` at the machine and give it HTTPS.
2. Build the storefront for the top of a site: `set VITE_BASE=/` then `npm run build` (the program itself needs no change).
3. Replace the `/shop` rule by a site (virtual host) for `shop.yourshop.com` that sends everything to the program, and add `shop.yourshop.com` to `ALLOWED_HOSTS`. Restart the program.
4. Customers will have to sign in again once (their sign-in is kept per address).

## When something is wrong

| You see | What it means | What to do |
|---|---|---|
| The storefront says **The shop is not taking orders yet** | There is no delivery area, or HQ has no exchange rate, or the program is not linked, or it cannot reach HQ | HQ screen: **Exchange rate** has a rate; **Online shop** says **Linked** and lists an area; the program's log says why a pull failed |
| An area shows **Not taking orders right now** | HQ has not heard from that area's shop for 10 minutes | The shop's server or its internet is off; it opens again by itself |
| **Prices and availability may be a little out of date** | The shop program has not been able to reach HQ for over 10 minutes | Fix the link between them; the last copy is shown meanwhile; orders still go through HQ, which checks again |
| A customer cannot place an order: "no longer available" | Someone else took it, or a till sold it | They choose **Adjust my cart**; this is normal |
| `npm run link` says the code is wrong, used or expired | Codes work once, for 30 minutes | Make a new one on HQ's **Online shop** page |
| Everything under `/shop/` shows the HQ sign-in page or a blank page | The proxy rule is missing or does not take `/shop` off | Check Part 5, step 3 and Part 8 |
| Nobody can sign in to the shop: "Too many tries" | Many tries from one address, or the proxy is not passing the customer's real address | Set `TRUST_PROXY=1` when a proxy is in front; wait a minute |
| After an update the page looks old | The browser kept the old page | Reload; if the new files are missing, restart the program (it lists its files when it starts) |

### Choosing the database (optional)

The shop keeps its data in one file by default (`DATABASE_PATH`), and **nothing needs to be set for that**. To use a database server instead, make an **empty database** on it first (PostgreSQL 13+, MySQL 8 or MariaDB 10.6+), then add these lines to `its settings (Part 5)` and restart. The program makes its own tables the first time it starts.

| Setting | Meaning |
|---|---|
| `DB_ENGINE` | `sqlite` (the default), `postgres` or `mysql` (use `mysql` for MariaDB too) |
| `DB_HOST`, `DB_PORT` | The database server (ports default to 5432 and 3306) |
| `DB_USER`, `DB_PASSWORD`, `DB_NAME` | The account and the empty database. **The password is a secret: keep this file readable by administrators only.** It is never printed or logged |
| `DB_SSL` | `true` to require an encrypted connection (use it when the database is on another machine), `no-verify` for a self-made certificate |
| `DB_FILE` | SQLite only: the file, instead of `DATABASE_PATH` |

A missing or wrong setting stops the program at start with a message that names it. **Backups (every engine):** the shop writes its own backup, once a day, as a file of its rows (`shop-YYYYMMDD-HHMMSS.dump.gz`, `.enc` when a passphrase is set). Nothing else has to be installed. Add `BACKUP_DIR` (without it there are **no** backups), and as you like `BACKUP_COPY_DIR` (a second place), `BACKUP_PASSPHRASE` (12 characters or more; **keep it on paper away from this machine**: the backup holds customer accounts and the shop's link to HQ), `BACKUP_AT` (default `02:00`) and `BACKUP_KEEP` (default 30), then restart. **Back up now:** `npm run backup` in the `marketplace` folder (safe while the shop runs). **Restore, with the shop stopped:** `npm run restore -- --from <file>` (add `--force` to replace a database that has data; the old one is kept beside it, or written to `BACKUP_DIR` on a database server). The catalog is pulled from HQ again within a minute. The same two commands move the shop to another engine: point the settings at an empty database there and restore.
