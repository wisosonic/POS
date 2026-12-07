# 03 · Installing a branch server

**Written for:** the installer, working at a shop, on the PC that will be the shop's **server**. The branch server keeps the shop's sales, stock, customers and cash. Every till in the shop talks to it, and a till will not sell while it cannot reach it. It also reports to HQ.

**Time:** about an hour for the server; allow more for the first connection to HQ, which downloads the whole catalog.

**Do first:** [manual 2](02-hq-installation.md) (HQ), if this shop is part of a chain. **Do after:** [manual 4](04-till-installation.md), for each till.

**Status of this manual:** the commands (first admin, connect to HQ) were tried against a running branch server and HQ, and the install script was run with `-DryRun`, in a packed folder on its own and next to the till folder. **The install itself (the scheduled task) has not yet been run on a real shop PC**, and no real shop network or printer has been used. Steps in that group say so.

## Part 1 · What you need

- The server PC from [manual 1](01-machine-specifications.md): an SSD, a **cable** to the shop's switch, on a **UPS**.
- The folder `branch-server`, packed with `npm run pack:project -- branch-server D:\transfer` (see the [index](README.md), section 4), on a USB stick. **That is the only folder this PC needs.**
- A **backup drive** (a USB disk, for example `E:`).
- **If the shop is part of a chain:** HQ's address (for example `https://hq.yourshop.com`), and either the owner's promise to **accept this shop's request** at HQ (the normal way: Part 5, Way 1) or the **one-time code** for this shop, which the owner makes at HQ under **Branches → Add a branch** ([manual 2](02-hq-installation.md), Part 6). The code is shown once; ask for **New code** if it was lost or has expired.
- **If the shop is alone** (no HQ), you need neither; see Part 5, "A shop without HQ".
- Paper and a pen, for the backup passphrase.

## Part 2 · Prepare the PC

1. Windows is up to date, the time zone is **(UTC+02:00) Beirut**, **Set time automatically** is on.
2. **Never sleep:** Settings → System → Power → **Screen and sleep**: **Never**. On a laptop also set **Closing the lid → Do nothing**. Set the Windows Update **active hours** to the shop's opening hours.
3. **Give the PC a fixed address** on the shop network, so that every till can always find it. The best way is in the **router**: find this PC in the list of connected devices and "reserve" its current address for it (a DHCP reservation). Note the address, for example `192.168.1.10`. If there is no router access, set it on the PC: Settings → Network & internet → Ethernet → **IP assignment → Edit → Manual**.
4. **Make the shop network "Private"** (in PowerShell as Administrator; use the name of your adapter from `Get-NetConnectionProfile`):

   ```
   Set-NetConnectionProfile -InterfaceAlias "Ethernet" -NetworkCategory Private
   ```
5. **Install Node.js** (LTS, 22 or newer): download the Windows installer (`.msi`, 64-bit) from nodejs.org, **keep every default**, then in a **new** PowerShell:

   ```
   node --version
   ```

   **You should see:** `v22.…` or higher.
6. **Copy the folder** `branch-server` to `C:\POS-app\branch-server` (the file `C:\POS-app\branch-server\package.json` must exist).
7. **Plug in the backup drive.** Make a folder on it, for example `E:\POS-backups`, and a folder on the PC for the first copy, for example `C:\POS\backups`.

**If this PC is also a till** (a one-till shop), do Parts 1 to 5 here, then [manual 4](04-till-installation.md) on the same PC, and use `127.0.0.1:3000` as the branch server's address there. Part 4 (letting other PCs in) is then not needed.

## Part 3 · Install the server

1. In PowerShell:

   ```
   cd C:\POS-app\branch-server
   npm install
   ```

   The internet is needed (a few minutes). Lines starting `npm warn` are normal. **You should see:** `added … packages` and no `npm error`. The branch server has nothing to build.

2. Open **PowerShell as Administrator** and go to the folder:

   ```
   cd C:\POS-app\branch-server
   ```

3. **Look first** (this changes nothing):

   ```
   powershell -ExecutionPolicy Bypass -File scripts\windows\install-service.ps1 -DryRun -BackupDir C:\POS\backups -BackupCopyDir E:\POS-backups
   ```

   It may print `NOTE: no built till screens next to this folder … this server will answer the API only.` **That is normal**: the tills run their own small program that serves the screens.

4. **Install:** the same command **without** `-DryRun`:

   ```
   powershell -ExecutionPolicy Bypass -File scripts\windows\install-service.ps1 -BackupDir C:\POS\backups -BackupCopyDir E:\POS-backups
   ```

   It asks for a **backup passphrase**, twice. Choose at least 12 characters, **write it on paper, and keep the paper away from this PC.** Without it no backup can ever be restored. It then makes the data folder `C:\POS`, writes `C:\POS\service.env` (only administrators can read it; it holds the sign-in secret and the passphrase), registers a scheduled task called **Darwish POS** that starts when Windows starts (before anyone signs in) and starts the server again if it stops, and waits for the server to answer.

   **You should see:** `The POS is running at http://localhost:3000 and will start by itself when the PC starts.` If it says the server did not answer within 40 seconds, read `C:\POS\logs\api.err.log` and `launcher.log` and see Part 11.

5. **Check it:**

   ```
   Get-ScheduledTask 'Darwish POS' | Select-Object TaskName, State
   (Invoke-WebRequest -UseBasicParsing http://localhost:3000/api/v1/healthz).StatusCode
   ```

   **You should see:** `Running`, then `200`.

## Part 4 · Let the tills reach the server (a shop with more than one PC)

By default the server listens on **this PC only**. Skip this part for a one-PC shop.

1. Open `C:\POS\service.env` in Notepad **as Administrator** and add two lines (use this PC's real address, and a name if you want tills to be able to type one):

   ```
   HOST=0.0.0.0
   ALLOWED_HOSTS=192.168.1.10
   ```

   `ALLOWED_HOSTS` is the list of names and addresses people will type to reach the server, separated by commas. **The server refuses any other**, on purpose. Save, then restart it:

   ```
   Stop-ScheduledTask 'Darwish POS'; Start-ScheduledTask 'Darwish POS'
   ```
2. **Open the port for the shop network only** (PowerShell as Administrator):

   ```
   New-NetFirewallRule -DisplayName "POS branch server" -Direction Inbound -Protocol TCP -LocalPort 3000 -Profile Private -Action Allow
   ```
3. **Test from a till PC** (any PC on the shop network):

   ```
   Test-NetConnection 192.168.1.10 -Port 3000
   ```

   **You should see:** `TcpTestSucceeded : True`. If it says `False`: wrong address, the PC is off, the cable, or the firewall rule (step 2), or the network is not "Private" (Part 2, step 4).

**About security.** On this plain-HTTP link the tills' sign-ins cross the shop's network without encryption. That is acceptable on a **private wired network that only the shop's equipment uses**. **Use HTTPS if any till or tablet uses Wi-Fi** (`docs/07-operations.md`, "A tablet or second PC", and `docs/08-security-review.md`, risk 2): make a certificate for the server and add `-TlsCert C:\POS\cert.pem -TlsKey C:\POS\key.pem` to the install command (or `TLS_CERT=` and `TLS_KEY=` in `service.env`). **Not yet tried by us:** a till PC's own program talking HTTPS to a branch server with a self-made certificate; the tested path is HTTP on the wired shop network, and HTTPS for a browser on a tablet.

## Part 5 · The first admin, and connecting to HQ

### The first admin: the first-run page

**On the server PC itself**, open a browser at `http://localhost:3000/` (or the till at `http://localhost:8080/` if the till program is on this PC). A server with no accounts sends you to the **first-run page** by itself ("Set up this server", four steps):

0. **The database (optional, above the admin form):** the page says which database the server keeps its data in (**SQLite in a file** unless you chose otherwise: **the right answer for most shops, change nothing**). To use PostgreSQL or MySQL/MariaDB instead, first make an **empty database** on that server, then press **Use PostgreSQL or MySQL instead**, fill in the address, port, database name, user name and password, press **Test the connection** (it must say *empty and ready*) and **Use this database**. The server restarts by itself and the page carries on on the new database. This can only be done now, before the first admin, and only on the server PC. If the server will not start afterwards, delete `C:\POS\database.json` (it holds the choice, with the password) and start it again. Part 11 and the appendix list the same settings for `service.env`, which wins over the page.
1. **Make the first admin:** your name, a username (`admin` is suggested) and a password of **at least 10 characters**, typed twice. A long sentence is best, and nobody else should know it. You are signed in at once.
2. **Your shop:** the **name** (printed on every receipt), the address and phone (optional) and the **receipt paper** (80 mm or 58 mm). **Do not skip this:** a new server starts with the name of the shop it was first built for.
3. **Is this shop part of a chain?**
   - **Yes:** the join wizard of Way 1 below (HQ's address, the shop's name; HQ's owner accepts). The exchange rate then comes from HQ. You can press **Continue** while HQ decides.
   - **No:** type **today's exchange rate** (whole pounds for one dollar). Products priced in dollars are sold at it.
4. **This server is ready:** it shows the address to type on the other PCs (or says plainly that the server answers only this PC, which is right for a one-PC shop; Part 4 explains how to open it to the others), whether the shop is in a chain, and links to **Add the tills**, **Add the managers and cashiers** and **Check the backups**. **Go to the till** ends the page.

**The first admin can only be made on the server PC itself.** From any other PC the page says so and offers nothing to fill in, and the server refuses the request. It also closes for good once there is any account: a second visitor gets "already has accounts". Nothing is lost if the page is left half-way: a signed-in admin who opens `/first-run` again carries on at step 2, and everything in it can also be done later in Settings.

*The command, for the way back:* if the admin's password is forgotten, or the page cannot be used, the same admin can be made or reset in a normal PowerShell, on the server PC. The password needs **at least 8 characters**:

```
$env:DATABASE_PATH = 'C:\POS\pos.db'
cd C:\POS-app\branch-server
npm run create-admin -- admin "a long password"
```

**You should see:** `Admin "admin" is ready.` It is safe to run while the server is running. Running it again with the same name **resets that admin's password**. Every other person (managers, cashiers) is made by the admin later, from a till screen (Part 6).

### A shop in a chain: connect it to HQ (about five minutes)

**Do this before anyone adds a product at this shop.** A shop connects with an **empty catalog**, because HQ owns the products and sends them down; a shop that already has its own products is refused (`CATALOG_NOT_EMPTY`).

**The first-run page (above) does this as its step 3.** To do it later, or from another screen, sign in as this shop's admin (the server PC's own browser works: the first till needs no enrolling), and do it **before anyone adds a product**. There are two ways in. The first is the normal one: the shop **asks**, and HQ's owner says yes.

**Way 1: ask HQ to accept this shop (recommended).**

1. At the shop: sign in as the admin → **Settings → HQ link**. The page offers **Join the chain** (step 1 of 3).
2. Type **HQ's address** (for example `https://hq.yourshop.com`), the **name of this shop**, and what it is (**a shop with tills** or **a warehouse**). A short code you would like and a note for HQ are optional. Press **Send the request to HQ**.
3. The page says **Waiting for HQ to accept** (step 2 of 3). **Tell HQ's owner:** at HQ, **Branches** shows a box **Branches asking to join** (and a number beside Branches in the menu). They press **Accept…**, check the code, name and kind, and confirm ([manual 8](08-hq-owner-guide.md)). You do nothing on this page: it notices by itself within about ten seconds. If HQ says no, the page shows the reason.
4. Step 3: a green box says **HQ accepted this branch**, the shop connects, and the link **Add the tills** opens **Settings → Tills**.

**Until HQ accepts, this shop is not active: it refuses to add a till or an enrolment code** (`BRANCH_NOT_ACTIVE`). That is on purpose. **Cancel the request** (on the waiting page) puts the shop back on its own, for a shop that will not join a chain after all. The request must come from a shop whose catalog is still empty, and a warehouse must be a fresh install: the page says so before it asks HQ.

**Way 2: with a one-time code (when HQ's owner is next to you).**

1. **At HQ:** **Branches** → add this shop (or **New code** for one that exists) and copy the one-time code. It is shown once.
2. **At the shop:** sign in as the admin → **Settings → HQ link** → **I have a one-time code from HQ**.
3. Type HQ's address (for example `https://hq.yourshop.com`) and the code, and press **Connect to HQ**.

**You should see:** a green box saying **online · Connected, and in step with HQ**, then the shop's name and code as HQ knows them. The first connection downloads the catalog, prices and the exchange rate, and sends HQ what this shop already holds; with a large catalog and pictures it can take several minutes, and the box may say something other than online for the first seconds. The page refreshes by itself. **Compare with HQ** checks that both sides hold the same figures.

The same page has **Send everything again** (safe to repeat, for when HQ reports a difference) and **Disconnect from HQ**. Once connected, **Settings → Exchange rate** says the rate is set at HQ.

*Without a till screen yet (the check from the server itself):* the same connection can be made with a command. It needs the admin you just made. Replace the two values marked `<…>`:

```
$base = 'http://localhost:3000/api/v1'
$pw = Read-Host 'Branch admin password' -AsSecureString
$login = Invoke-RestMethod "$base/auth/login" -Method Post -ContentType 'application/json' -Body (@{ username = 'admin'; password = [Net.NetworkCredential]::new('', $pw).Password } | ConvertTo-Json)
$h = @{ Authorization = "Bearer $($login.accessToken)" }
Invoke-RestMethod "$base/sync/connect" -Method Post -Headers $h -ContentType 'application/json' -Body (@{ url = '<https://hq.yourshop.com>'; code = '<the one-time code>' } | ConvertTo-Json) | Out-Null
Start-Sleep -Seconds 10
Invoke-RestMethod "$base/sync/status" -Headers $h | Select-Object linked, state, lastError
```

It should print `linked : True`, `state : online` and an empty `lastError`.

If it fails:

| You see | Meaning |
|---|---|
| "That code is wrong, already used or has expired" (a `422`) | The code was already used, has expired, or was typed wrong. At HQ: **Branches → New code**, then connect again |
| "already has products" (`409`, `CATALOG_NOT_EMPTY`) | This shop already has products of its own. It cannot join a chain with them; use a fresh install |
| "Cannot reach HQ", or an address / certificate error | The shop's internet, HQ's address, or HQ's name and certificate (manual 2, Part 4). Open HQ's address in this PC's browser to see what it says |
| The status box says HQ is older than this branch (or "incompatible") | Update HQ first (manual 2, Part 8) |

**Check it from HQ:** HQ → **Overview** (or **Branches**) shows this shop as **connected**, and **Branch activity** shows its report within a minute. Open this shop's till screens (manual 4), and the products and the exchange rate are there.

### A shop without HQ

Skip the connection: choose **No, it works on its own** in the first-run page, which asks for today's exchange rate (it can be changed later at **Settings → Exchange rate**). After manual 4, the admin adds the products at **Menu → Products** (one at a time, or from a CSV file with the same columns as HQ's template, [manual 2](02-hq-installation.md), Part 6). **A shop that is alone can still be connected to an HQ later, but only while its catalog is empty.**

## Part 6 · The shop's settings (from a till screen, signed in as the admin)

These are done on a till screen ([manual 4](04-till-installation.md)); they are listed here because they belong to the server.

1. **Settings → Shop and receipts:** the shop's name and receipt header, the **receipt width** (42 for 80 mm paper, 32 for 58 mm). **If the receipt printer is on this same PC** and the server prints by itself, also type the printer's exact Windows name here. A till PC with its own printer uses the **print agent** instead ([manual 4](04-till-installation.md), Part 5).
2. **Settings → Users:** add the managers and cashiers. Give each a first password (they are made to choose their own the first time they sign in) and, for a cashier, a PIN. **A PIN is for cashiers only**: managers and admins always sign in with a password.
3. **Settings → Tills:** one row per till. Done in manual 4.
4. **Settings → Exchange rate:** for a **shop without HQ** only. In a chain the rate comes from HQ.

## Part 7 · Backups

- **What happens:** every day from 02:00 (`BACKUP_AT`) the server makes a safe, checked, encrypted copy of its database **while the shop keeps selling**, writes it to `C:\POS\backups` and to the second place `E:\POS-backups`, and keeps the newest 30 in each (product pictures are copied too). If the PC was off at that hour, the backup is made as soon as it is back on.
- **Where you see it:** **Settings → Backups** (admin) shows the last backup and has **Back up now**. If the newest backup is more than 36 hours old, every manager sees a red **Backup overdue** chip at the top of the screen. The usual causes: the USB drive was unplugged, or the disk is full.
- **From the command line**, while the shop is open: `$env:DATABASE_PATH='C:\POS\pos.db'; $env:BACKUP_PASSPHRASE='<passphrase>'; cd C:\POS-app\branch-server; npm run backup -- --to E:\POS-backups`.
- **The restore drill: do it once now, and every quarter.** A backup you have never restored is a hope, not a backup. On a different PC with `branch-server` installed (Part 3, step 1): copy a backup file (`pos-YYYYMMDD-HHMMSS.db.enc`) and the passphrase; then

  ```
  $env:BACKUP_PASSPHRASE = 'the passphrase from the paper'
  cd C:\POS-app\branch-server
  npm run restore -- --from D:\copy\pos-20261201-020000.db.enc --db D:\drill\pos.db
  ```

  Start a server on it (`$env:DATABASE_PATH='D:\drill\pos.db'; $env:PORT='3100'; npm start`) and look at yesterday's sales. The restore checks the file **before** touching anything, and a wrong passphrase or a file that is not a shop's database changes nothing. A restored shop that was connected to HQ is older than HQ: HQ keeps a copy of everything the shop sent, and the shop can send its history again; see `docs/17-chain-rollout.md`, section 6.
- **A real disaster** (the PC died): install on a new PC (Parts 2 to 3), **stop** the task (`Stop-ScheduledTask 'Darwish POS'`), restore into `C:\POS\pos.db` adding `--force` (the old file is kept beside it), start the task, and check a recent sale before opening. Anything sold after the last backup is not in it.

## Part 8 · Is this PC ready for opening day? (read-only check)

After the till is installed too ([manual 4](04-till-installation.md)):

```
cd C:\POS-app\branch-server
npm run preflight -- --env C:\POS\service.env
```

It looks at the real PC and database and prints `PASS`, `WARN` or `FAIL` for each thing: the settings, the backups (a folder, a second copy, encryption), an active admin, an exchange rate in force, the database. **Do not open the shop until every `FAIL` is fixed.** A `WARN` about "this server serves no web app" is normal when the tills run their own program. It never prints a password or the passphrase.

## Part 9 · Updating the server

**In a chain, update HQ first** (manual 2, Part 8), then the shops one at a time, in a quiet hour: **the tills cannot sell while the server restarts**, so do it when the shop is shut or slow (a few minutes).

1. **Settings → Backups → Back up now.**
2. `Stop-ScheduledTask 'Darwish POS'`
3. Replace the contents of `C:\POS-app\branch-server` with the new packed folder, then in it `npm install`.
4. `Start-ScheduledTask 'Darwish POS'`. The server brings its database up to date by itself at the first start, **after making a copy of it** in a `pre-upgrade` folder beside the database (the newest 5 are kept); if a step fails nothing is changed and the server stops with the reason in `api.err.log`. Software older than its database refuses to start rather than damage it.
5. Look at a recent sale, and at HQ → **Overview**.

To go back: stop the task, put the old folder back, restore the `pre-upgrade` copy named for the old version (Part 7, with `--force`).

## Part 10 · Removing the server

As Administrator, in `C:\POS-app\branch-server`: `powershell -ExecutionPolicy Bypass -File scripts\windows\install-service.ps1 -Uninstall`. The data in `C:\POS` and the backups are **not** touched.

## Part 11 · When something is wrong

| What you see | What to look at |
|---|---|
| The install script says Node.js is missing or too old | Part 2, step 5; open a **new** PowerShell |
| `npm install` fails with a long error mentioning `gyp` or `Visual Studio` | The packages normally download ready-made. Use the 64-bit LTS Node from nodejs.org, check the internet, run `npm install` again |
| "The server did not answer within 40 seconds" | `C:\POS\logs\api.err.log` and `launcher.log`. `port 3000 is held by …` means another program uses the port: close it, or reinstall with `-Port` |
| Tills say they cannot reach the branch server | The server PC is on and the task is `Running`; `Test-NetConnection <address> -Port 3000` from a till (Part 4, step 3); the address in the till is the fixed one; the address is in `ALLOWED_HOSTS` |
| A till says "does not accept this address" | Add the exact address or name that till uses to `ALLOWED_HOSTS` (Part 4, step 1) and restart the task |
| The shop's tills all stopped | The server PC lost power or is off: switch it on; the task starts it by itself. Nothing already sold is lost |
| **Backup overdue** | Settings → Backups; is the USB drive plugged in? is the disk full? `api.err.log` |
| The shop's PC died and this shop is in a chain | **Replace the server from HQ:** install a fresh server (this manual, Parts 1 to 5, the first-run page), then ask HQ's owner to press **Replace server** on this branch (HQ → Branches) and type the code they show at **Settings → HQ link → I have a one-time code from HQ**. The sales, stock, customers and registers come back from HQ; the shop's accounts, tills and settings do not, so add them again. **Better, if you still have a backup of the old PC (even a day old):** after installing but BEFORE the first-run page, with the service stopped, run `npm run adopt-backup -- --from <backup file>`: it brings the accounts (same passwords), tills and settings, so you skip the first-run page and sign in as before (`docs/24` §10) [Manual 8](08-hq-owner-guide.md) has HQ's side |
| This server says "HQ does not recognise this server" | A different server connected, or an older backup was restored over this branch. It records nothing, on purpose. Ask HQ's owner to replace this branch's server and install a fresh one (the row above) |
| The admin forgot the password | `npm run create-admin -- admin "a new long password"` (Part 5) |
| Receipts do not print from the server but do from the browser | The server runs as the SYSTEM account, which can use only printers installed **for all users**: reinstall the printer for all users ([manual 4](04-till-installation.md), Part 5) |
| HQ shows this shop **silent** | The shop's internet is down or the PC is off. Its tills **keep selling**, and it catches up by itself |
| After a Windows update the server is down | `Get-ScheduledTask 'Darwish POS'` should say `Running`; if not, `Start-ScheduledTask 'Darwish POS'` and read `launcher.log` |
| Power cut | The data is safe: every sale is saved in one step before the receipt prints. A UPS lets the PC shut down cleanly |

## Appendix · The settings file

`C:\POS\service.env` is read each time the server starts (restart it after any change). The install script writes the first lines; the rest are optional.

| Setting | Meaning |
|---|---|
| `NODE_ENV=production`, `NODE_EXE`, `APP_DIR`, `JWT_SECRET` | Set by the install script. **Do not change or share `JWT_SECRET`** |
| `DATABASE_PATH` | `C:\POS\pos.db` |
| `PORT` | 3000 |
| `HOST` | `127.0.0.1` (this PC only) by default; `0.0.0.0` to let the shop network in (Part 4) |
| `ALLOWED_HOSTS` | The names and addresses the server answers to, comma separated, besides this PC's own |
| `TLS_CERT`, `TLS_KEY` | Both or neither: serve HTTPS (Part 4) |
| `BACKUP_DIR`, `BACKUP_COPY_DIR`, `BACKUP_PASSPHRASE`, `BACKUP_AT`, `BACKUP_KEEP` | Backups (Part 7). Without `BACKUP_DIR` there are **no** backups |
| `UPLOADS_DIR` | Where product pictures are kept (default: beside the database) |
| `WEB_DIST` | Only if the till screens are built next to this folder and this server should serve them itself; not needed when the tills run their own program |

### Choosing the database (optional)

The branch server keeps its data in one file by default (`DATABASE_PATH`), and **nothing needs to be set for that**. To use a database server instead, make an **empty database** on it first (PostgreSQL 13+, MySQL 8 or MariaDB 10.6+), then add these lines to `C:\POS\service.env` and restart. The program makes its own tables the first time it starts.

| Setting | Meaning |
|---|---|
| `DB_ENGINE` | `sqlite` (the default), `postgres` or `mysql` (use `mysql` for MariaDB too) |
| `DB_HOST`, `DB_PORT` | The database server (ports default to 5432 and 3306) |
| `DB_USER`, `DB_PASSWORD`, `DB_NAME` | The account and the empty database. **The password is a secret: keep this file readable by administrators only.** It is never printed or logged |
| `DB_SSL` | `true` to require an encrypted connection (use it when the database is on another machine), `no-verify` for a self-made certificate |
| `DB_FILE` | SQLite only: the file, instead of `DATABASE_PATH` |

A missing or wrong setting stops the program at start with a message that names it. **Moving between engines** is a backup and a restore: take a backup, stop the program, change the settings to the new empty database, and run `npm run restore -- --from <backup file> --force` (the restore command reads both kinds of backup; `docs/07-operations.md` §3 has the steps). On a database server the backup is written by the program itself as rows (`.dump.gz`, encrypted with the same passphrase): nothing else has to be installed. A connected branch that is replaced from HQ (Part 11) can come back on any engine.
