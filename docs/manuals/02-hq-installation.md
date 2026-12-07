# 02 · Installing HQ

**Written for:** the installer, working on the HQ machine. HQ is the owner's office for the whole chain: the product catalog and prices, the staff accounts, the exchange rate, every shop's sales and reports, and (if used) attendance and payroll. **Do this manual first**: a shop is connected to HQ with a one-time code that HQ makes.

**Time:** about an hour, plus the internet name and proxy if HQ is reached from outside.

**Status of this manual:** the commands that talk to HQ (first admin, exchange rate) were tried against a running HQ. The Windows install script was run with `-DryRun` and parsed, but **has not yet been used to install the service on a real machine**, and the internet proxy is described but **not tried by us**. Where a step is in that group it says so.

## Part 1 · What you need

- The HQ machine from [manual 1](01-machine-specifications.md), switched on and signed in as a Windows **administrator**.
- A **second disk or drive** for backups (for example `E:`), ideally not in the same room as the machine.
- The folder `cloud-hq`, packed with `npm run pack:project -- cloud-hq D:\transfer` (see the [index](README.md), section 4), on a USB stick.
- **If HQ is reached from outside the building** (it will be, as soon as there is a second shop): an internet name such as `hq.yourshop.com` pointing at HQ's public address, and the ability to open ports 80 and 443 to this machine on the router or the hosting panel.
- Paper and a pen, for the backup passphrase.

## Part 2 · Prepare the machine

1. **Windows is up to date**, the time zone is **(UTC+02:00) Beirut** and **Set time automatically** is on (Settings → Time & language).
2. **Never sleep:** Settings → System → Power → **Screen and sleep**: set both **Never** when plugged in. Set the **active hours** (Windows Update → Advanced options) so updates do not restart it at a bad moment.
3. **Install Node.js** (the LTS version, 22 or newer): download the Windows installer (`.msi`, 64-bit) from nodejs.org, run it, **keep every default**, and leave the optional "native tools" box unticked. Open a **new** PowerShell and check:

   ```
   node --version
   ```

   **You should see:** `v22.…` or higher (for example `v24.…`). If you see "not recognized", close PowerShell and open a new one; if it still fails, the installer did not finish.
4. **Copy the folder** `cloud-hq` from the USB stick to `C:\POS-app\cloud-hq` (so the file `C:\POS-app\cloud-hq\package.json` exists). Do not put it in a folder with spaces in its name.
5. **Plug in the backup drive** and note its letter (for example `E:`). Make a folder on it, for example `E:\HQ-backups`. Make a second folder on the machine's own disk for the first copy, for example `D:\HQ-backups` (or `C:\HQ-backups` if there is only one disk; a backup on the same disk helps against mistakes but not against the disk dying, which is why the second copy is on the other drive).

## Part 3 · Install HQ

1. In PowerShell:

   ```
   cd C:\POS-app\cloud-hq
   npm install
   npm run build
   ```

   `npm install` downloads the packages (a few minutes; **the internet is needed**). Lines starting `npm warn` are normal. **You should see:** `added … packages` and no `npm error`. `npm run build` builds the **HQ screen**; **you should see:** `built in …`. Without it HQ answers the programs only and has no screen.

2. Open **PowerShell as Administrator** and go to the folder:

   ```
   cd C:\POS-app\cloud-hq
   ```

3. **Look first** (this changes nothing):

   ```
   powershell -ExecutionPolicy Bypass -File scripts\windows\install-service.ps1 -DryRun -BackupDir D:\HQ-backups -BackupCopyDir E:\HQ-backups -PublicName hq.yourshop.com
   ```

   It lists each step it would take. Replace `hq.yourshop.com` with HQ's real internet name. (If you do not have a name yet, leave `-PublicName` out and add it later, Part 4.)

4. **Install:** run the same command **without** `-DryRun`:

   ```
   powershell -ExecutionPolicy Bypass -File scripts\windows\install-service.ps1 -BackupDir D:\HQ-backups -BackupCopyDir E:\HQ-backups -PublicName hq.yourshop.com
   ```

   It asks for a **backup passphrase**, twice. Choose at least 12 characters, **write it on paper, and keep the paper away from this machine.** Without it no backup can ever be restored. Then it makes the data folder `C:\POS-HQ`, writes the settings file `C:\POS-HQ\service.env` (only administrators can read it), registers a Windows scheduled task called **Chain HQ** that starts when Windows starts and starts HQ again if it stops, and waits for HQ to answer.

   **You should see:** `HQ is running at http://localhost:4000 and will start by itself when the PC starts.` If you see "HQ did not answer within 40 seconds", look at `C:\POS-HQ\logs\hq.err.log` and `launcher.log`, and see Part 10.

   Do **not** add `-BindAll` when the proxy of Part 4 runs on this same machine: HQ then listens on this PC only and nothing can reach its plain-HTTP port from outside. Use `-BindAll` only if the proxy is on a different machine.

5. **Check it is running:**

   ```
   Get-ScheduledTask 'Chain HQ' | Select-Object TaskName, State
   (Invoke-WebRequest -UseBasicParsing http://localhost:4000/api/v1/healthz).StatusCode
   ```

   **You should see:** `Running`, then `200`.

## Part 4 · Put HQ on the internet (do this when the first shop is about to connect)

HQ speaks plain HTTP. **Before anything outside the building can reach it, put a TLS proxy in front of it and give it a real name**, so passwords and sales never cross the internet in the clear. This part is described, not yet tried by us on a real server.

1. **DNS:** at the domain's provider, make `hq.yourshop.com` point to HQ's public address (an "A" record). A home or office connection with a changing address needs a fixed address from the provider, or a "dynamic DNS" service.
2. **The router / hosting panel:** forward ports **80 and 443** to this machine, and allow them in the Windows firewall (Windows Defender Firewall → Inbound Rules, or in PowerShell as Administrator: `New-NetFirewallRule -DisplayName "HQ web" -Direction Inbound -Protocol TCP -LocalPort 80,443 -Action Allow`). **Do not open port 4000.**
3. **The proxy.** **Caddy** (caddyserver.com) is the simplest because it gets and renews the certificate by itself. Install Caddy for Windows and give it this `Caddyfile`:

   ```
   hq.yourshop.com {
       reverse_proxy 127.0.0.1:4000
   }
   ```

   Run it as a Windows service by following Caddy's own "Windows service" instructions, so it starts at boot. (Another proxy, such as nginx or IIS, works the same way: HTTPS in, plain HTTP to `127.0.0.1:4000` out, and it must pass the original name through.)
4. **HQ must know its own name.** If you left `-PublicName` out in Part 3, open `C:\POS-HQ\service.env` in Notepad **as Administrator**, add the line `ALLOWED_HOSTS=hq.yourshop.com`, save, and restart HQ:

   ```
   Stop-ScheduledTask 'Chain HQ'; Start-ScheduledTask 'Chain HQ'
   ```

   HQ refuses any name it was not told, on purpose (this stops a web page on the internet from pointing its own name at HQ).
5. **Test from another computer** (a phone on mobile data is a good test): open `https://hq.yourshop.com`. **You should see:** HQ's sign-in page with a padlock.

## Part 5 · The first admin, and signing in

1. **On the HQ machine itself**, open a browser at `http://127.0.0.1:4000/` (a different port if you changed `PORT`). An HQ with no accounts sends you to the **first-run page** by itself ("Set up HQ", three steps):
   1. **Make the owner's account:** your name, a sign-in name (`owner` is suggested) and a password of **at least 12 characters**, typed twice. A long sentence is best. You are signed in at once and do not have to choose another password.
   2. **The chain's exchange rate:** today's rate in whole lira for one dollar (for example `90,000`). You can press **Later**, but shops show no dollar prices, and the online shop none at all, until a rate exists.
   3. **HQ is ready:** it says plainly whether HQ is making backups (see Part 7: do it **before** real data arrives), and links to **Bring the shops in**, **Load the products** and **Add the other people**.

   **The first account can only be made on the HQ machine itself, never through the public address** (`https://hq.yourshop.com`): HQ refuses it there, because that address reaches HQ through the proxy. If the HQ machine has no screen, open an **SSH tunnel** from your own computer (`ssh -L 4000:127.0.0.1:4000 <the machine>`) and use `http://127.0.0.1:4000/` in your own browser: the tunnel arrives on the machine itself, so it works. The page also closes for good once there is any account.

   *The command, for the way back:* if the owner's password is forgotten, or the page cannot be used, the same account can be made or reset in a normal PowerShell, on the HQ machine. The password must be **at least 12 characters**:

   ```
   $env:DATABASE_PATH = 'C:\POS-HQ\hq.db'
   cd C:\POS-app\cloud-hq
   npm run create-admin -- owner "a long password of twelve or more characters"
   ```

   **You should see:** `HQ admin "owner" is ready.` Running it again with the same name **resets that admin's password**. Do not leave `HQ_ADMIN_TOKEN` set in the settings file: it is a break-glass key and should not exist once real accounts do.
2. Sign in at `https://hq.yourshop.com` (or `http://localhost:4000` on the HQ machine) as the owner. Use this address for everything except the first account.
3. **Make the other accounts** under **Staff**: one for each person who should use HQ (the owner's own account, a catalog manager, the accountant). Give each a temporary password of at least 12 characters; **each person is made to choose their own at first sign-in**. The roles, from least to most: **viewer** (reads reports), **catalog** (products, prices, the exchange rate), **hr** (people, attendance, schedules), **payroll** (pay), **admin** (everything), and **employee** (a person's own attendance and payslips only).
   **The managers and admins of the shops are made under Branch accounts, not Staff:** name, role, a temporary password and the branches each works at. They are sent to those branches and sign in there even when HQ is away. Cashiers are made at each shop (Menu → Users); a connected shop's Users screen refuses to make a manager or admin.

## Part 6 · The first settings

### The exchange rate

The rate is LBP per US dollar. **At HQ it is set for the whole chain, and every shop receives it.** A connected shop cannot set its own.

In HQ open **Exchange rate** (needs the **catalog** or **admin** role; every other role can read it). It shows the rate in force and the earlier ones. (The first-run page, Part 5, already asked for the first rate: skip this if you gave it.)

1. Type today's rate in **New rate (L.L. for one dollar)**, in whole numbers, for example `90,000`.
2. To start it later, tick **Start it later** and choose the time.
3. Press **Set the rate**. If it is more than 10% away from the rate in force, HQ asks "Is that right?" first (an extra zero is far more likely than a real move).

**You should see:** **Right now** shows `1$ = 90,000 L.L.`, and the new row is marked **In force**. Every connected shop receives it within moments. **Do this first thing on every day the rate moves.** Every sale keeps the rate it was made at, forever.

*Without the screen (a script, or a computer with no browser):* the same thing is `POST /api/v1/exchange-rates` with `{ "rateLbpPerUsd": 90000 }` and an HQ session token (see [docs/18](../18-hq-screen.md)).

### The products

The customer's product list normally starts as a spreadsheet. In HQ: **Catalog → Import**.

1. Press **Download a template** and fill it in the spreadsheet; save it as **CSV**. The columns are `name` (required), `barcode`, `price`, `cost`, `currency` (`LBP` or `USD`), `category`, `brand`, `unit`, `supplier`, `stock_alert`, `receipt_name`. A product with a price in dollars uses `USD` in `currency` and the price as, for example, `2.50`; a price in pounds is a whole number such as `15000`.
2. **Make long barcodes text in the spreadsheet** (Excel turns `7612345678901` into `7.6E+12`, and the import refuses that rather than guess).
3. Paste or choose the file and press **Check the file**. It lists every row and what would happen (new, changed, a problem). **A file with any problem writes nothing**: fix the rows it names and check again.
4. Tick **Create categories, brands and suppliers that are not there yet** if they are new. **Units are never created** by an import (they decide which products can be sold by weight); a unit named in the file must already exist.
5. When the check is clean, press **Apply to the whole chain**. Every connected shop receives the products.

Do this **before** the first shop connects, or just after: a shop's own catalog must be empty when it connects (manual 3).

### The branches

Under **Branches**, press **Add a branch** for each shop: a short **code** (1 to 8 letters or digits, for example `HAM`), a **name**, and the **kind**: **Shop (has tills)** or **Stock (warehouse, no tills)**. Press **Add and make its code**. HQ shows a **one-time code**, **once** and valid for a limited time: copy it for the installer of that shop ([manual 3](03-branch-server-installation.md), Part 5). **New code** makes another if it expires. The kind **cannot be changed** after the branch connects.

A shop can also **ask to join** from its own setup page. Its request then appears under **Branches** in a box **Branches asking to join** (and as a number beside Branches in the menu). Press **Accept…**, confirm or change the **code**, **name** and **kind**, and press **Accept this branch**: the shop is created and connects by itself, with no code to copy. **Decline…** with a reason tells the shop why. Only an admin can decide; a request nobody answers is dropped after 14 days.

## Part 7 · Backups and the restore drill

HQ holds the whole chain, so this matters more here than anywhere.

- **What happens:** every day from 02:00 (`BACKUP_AT`) HQ makes a safe, checked, encrypted copy of its database **while it works**, writes it to `D:\HQ-backups` and to the second place `E:\HQ-backups`, and keeps the newest 30 in each. If the machine was off at that hour, the backup is made as soon as it is back on.
- **Where you see it:** HQ → **Backups** (admin only): the last backup, whether it worked, and a **Back up now** button. An overdue backup also shows on the **Overview** page.
- **The settings** are in `C:\POS-HQ\service.env`: `BACKUP_DIR`, `BACKUP_COPY_DIR`, `BACKUP_PASSPHRASE`, `BACKUP_AT`, `BACKUP_KEEP`. Change one, then restart HQ (Part 4, step 4).

**The restore drill. Do it once before the first shop goes live, and every quarter.** A backup you have never restored is a hope, not a backup. On **a different machine** with `cloud-hq` installed (Part 3, steps 1 only):

1. Copy a backup file (`hq-YYYYMMDD-HHMMSS.db.enc`) and the passphrase (from the paper) to it.
2. Restore into a **new** file:

   ```
   $env:BACKUP_PASSPHRASE = 'the passphrase from the paper'
   cd C:\POS-app\cloud-hq
   npm run restore -- --from D:\copy\hq-20261201-020000.db.enc --db D:\drill\hq.db
   ```
3. Start HQ on it and look at it: `$env:DATABASE_PATH = 'D:\drill\hq.db'; $env:PORT = '4100'; npm start`, then open `http://localhost:4100` and sign in. The staff, branches and products are there.

The restore checks the file **before** it touches anything: a wrong passphrase, a damaged file, or a **shop's** backup instead of HQ's is refused and changes nothing. **A real disaster** (the machine died): install on a new machine (Parts 2 to 3), **stop** the task (`Stop-ScheduledTask 'Chain HQ'`), restore into `C:\POS-HQ\hq.db` adding `--force` (the old file is kept beside it), start the task, and look at a recent record. HQ will then be as old as the backup; every shop compares itself with HQ each day and can send its history again, so a shop's own records come back, but things made only at HQ since the backup (an order, a price) must be made again.

## Part 8 · Updating HQ

**HQ first, then the shops, one at a time, in a quiet hour.**

1. HQ → **Backups** → **Back up now**.
2. `Stop-ScheduledTask 'Chain HQ'`
3. Replace the contents of `C:\POS-app\cloud-hq` with the new packed folder (keep nothing from the old `node_modules`), then in it run `npm install` and `npm run build`.
4. `Start-ScheduledTask 'Chain HQ'`. HQ brings its database up to date by itself the first time it starts, **after making a copy of it** in a `pre-upgrade` folder beside the database (the newest 5 are kept). If anything fails, **nothing is changed** and HQ stops with the reason in `hq.err.log`.
5. Look at **Overview**: a shop on an older version shows **older version** (still works); one HQ no longer accepts shows **too old** until it is updated (its tills keep selling and nothing is lost).

To go back: stop the task, put the old folder back, restore the `pre-upgrade` copy named for the old version (the restore command of Part 7, with `--force`).

## Part 9 · Removing HQ

`powershell -ExecutionPolicy Bypass -File scripts\windows\install-service.ps1 -Uninstall` (as Administrator, in `C:\POS-app\cloud-hq`) removes the scheduled task. The data in `C:\POS-HQ` and the backups are **not** touched.

## Part 10 · When something is wrong

| What you see | What to look at |
|---|---|
| The install script says Node.js is missing or too old | Install Node.js 22 or newer for all users (Part 2, step 3), open a **new** PowerShell |
| `npm install` fails with a long error mentioning `gyp` or `Visual Studio` | The packages normally download ready-made. This means that did not work: use the 64-bit LTS Node from nodejs.org, check the internet, and run `npm install` again |
| "HQ did not answer within 40 seconds" | `C:\POS-HQ\logs\hq.err.log` and `launcher.log`. A line "port 4000 is held by …" means another program uses the port: close it or choose another `-Port` |
| HQ answers at `localhost:4000` but shows no screen, only text | The screen is not built: run `npm run build` in `C:\POS-app\cloud-hq` and restart HQ |
| From outside, the browser says the name is not accepted, or HQ answers `403` | `ALLOWED_HOSTS` in `C:\POS-HQ\service.env` does not have the exact name people type (Part 4, step 4) |
| No padlock, or a certificate warning | The proxy (Part 4): ports 80 and 443 reach it, the name points to this address, the proxy is running |
| A shop is **silent** or **never connected** on Overview | Is that shop's PC on and its internet up? **Its tills keep selling and nothing is lost**; it catches up by itself. Never connected: its installer has not finished [manual 3](03-branch-server-installation.md), Part 5 |
| **Backup overdue** | HQ → Backups; is the second drive plugged in? is the disk full? `hq.err.log` |
| The owner forgot the admin password | `npm run create-admin -- owner "a new long password"` (Part 5, step 1) |
| After a Windows update everything is down | The task starts at boot: `Get-ScheduledTask 'Chain HQ'` should say `Running`; if not, `Start-ScheduledTask 'Chain HQ'` and read `launcher.log` |

## Appendix · The settings file

`C:\POS-HQ\service.env` is read each time HQ starts (restart HQ after any change). The install script writes the first six; the rest are optional.

| Setting | Meaning |
|---|---|
| `NODE_ENV=production`, `NODE_EXE`, `APP_DIR` | Set by the install script. Do not change |
| `DATABASE_PATH` | `C:\POS-HQ\hq.db` |
| `PORT` | 4000 |
| `HOST` | `0.0.0.0` only with `-BindAll`; otherwise HQ listens on this machine only |
| `ALLOWED_HOSTS` | The names HQ answers to (from `-PublicName`), comma separated |
| `BACKUP_DIR`, `BACKUP_COPY_DIR`, `BACKUP_PASSPHRASE`, `BACKUP_AT`, `BACKUP_KEEP` | Backups (Part 7). Without `BACKUP_DIR` there are **no** backups |
| `ALERT_WEBHOOK_URL`, `ALERT_FORMAT` | Messages to the owner when something is wrong (a Slack, Discord, Mattermost or ntfy web address, https only; `ALERT_FORMAT=text` for ntfy). Treat the address like a password. **Easier: sign in to HQ, Overview page, Messages to the owner, paste the address, Save, Send a test message** (no restart); an address saved there wins over this file. Without either, nothing is sent |
| `UPLOADS_DIR` | Where product pictures are kept (default: beside the database) |
| `HQ_ADMIN_TOKEN` | Leave it out (a break-glass key, not needed once accounts exist) |

### Choosing the database (optional)

**The easy way (before the owner's account exists):** on the HQ machine, open `http://127.0.0.1:4000/first-run`. Above the owner's form, press **Use PostgreSQL or MySQL instead**, fill in the address, port, database name, user name and password of an **empty** database, press **Test the connection** (it must say *empty and ready*) and **Use this database**. HQ restarts by itself and the page carries on. It is closed once the owner's account exists, and works only on the HQ machine itself (never through the public address). It writes `C:\POS-HQ\database.json` (with the password: keep that folder to administrators); if HQ will not start afterwards, delete that file. **The settings below are the other way and win over the page.**

HQ keeps its data in one file by default (`DATABASE_PATH`), and **nothing needs to be set for that**. To use a database server instead, make an **empty database** on it first (PostgreSQL 13+, MySQL 8 or MariaDB 10.6+), then add these lines to `C:\POS-HQ\service.env` and restart. The program makes its own tables the first time it starts.

| Setting | Meaning |
|---|---|
| `DB_ENGINE` | `sqlite` (the default), `postgres` or `mysql` (use `mysql` for MariaDB too) |
| `DB_HOST`, `DB_PORT` | The database server (ports default to 5432 and 3306) |
| `DB_USER`, `DB_PASSWORD`, `DB_NAME` | The account and the empty database. **The password is a secret: keep this file readable by administrators only.** It is never printed or logged |
| `DB_SSL` | `true` to require an encrypted connection (use it when the database is on another machine), `no-verify` for a self-made certificate |
| `DB_FILE` | SQLite only: the file, instead of `DATABASE_PATH` |

A missing or wrong setting stops the program at start with a message that names it. **Moving between engines** is a backup and a restore: take a backup, stop the program, change the settings to the new empty database, and run `npm run restore -- --from <backup file> --force` (the restore command reads both kinds of backup; `docs/07-operations.md` §3 has the steps). On a database server the backup is written by the program itself as rows (`.dump.gz`, encrypted with the same passphrase): nothing else has to be installed.
