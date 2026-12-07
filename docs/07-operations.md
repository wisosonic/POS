# 07 · Running a branch: the server PC and the tills

> **To install, use the step-by-step manuals in [`docs/manuals/`](manuals/README.md)** (HQ, branch server, till, machine specifications, opening-day checklist). They are newer than this page (the commands below use the project folders as they are today, `cd branch-server`), and the install of a branch server no longer needs the till folder next to it. This page stays as the reference for how things work.

How a branch is installed, started, backed up and restored: the branch server PC, each till PC, and (briefly) the link to HQ. It was first written for one till on one PC, which is still a valid setup for a shop that is not in a chain; the sections say what changes with more tills. Written for the person who looks after the PC, not for a developer. Everything here was run for real in tests except the Windows install itself (see "What has not been run on a real till PC").

## 1. What runs where

A **branch** is one branch server and one or more tills (docs/04 §1). Three kinds of machine can be involved, and in a small shop one PC is the first two:

- the **branch server PC** (Windows): runs the server, one program that owns the database file and the pictures, and does the nightly backup. Only this program writes the file. If the branch is connected, it also sends the branch's facts to HQ and takes HQ's catalog, prices and rate (docs/12). It listens on `127.0.0.1` only until you set `HOST` and `ALLOWED_HOSTS` (see "A tablet or second PC").
- each **till PC**: runs the **till program** (`till/`, port 8080), which serves the till screens to the browser and passes the calls to the branch server. It keeps the one sale in doubt and a copy of the items on its own disk, and it stops selling while the branch server is away (docs/14). The **browser** opens `http://localhost:8080` here. The **USB receipt printer**, cash drawer and scanner are plugged into this PC and set on its Settings > Hardware page.
- the **HQ server** (in the cloud): not on any shop PC. Whoever installs the chain looks after it (docs/17, `docs/manuals/02-hq-installation.md`).

**The simplest shop (one till, not part of a chain):** one Windows PC runs the branch server and the till program, with the browser and the printer on the same PC. This is how the first shop ran and it still works; "First install" below describes it (the browser can open the server directly on `http://localhost:3000`).

With **more than one till** the branch server stays on one PC and the other tills are browsers on other PCs or tablets, each with its own till program: see "The till's own server" and "A tablet or second PC" (HTTPS is needed), then add each till under Menu > Settings > Tills so that it has its own register. A till whose printer is on a different PC than the server needs a **print agent** (below). To join the branch to a chain, an admin uses **Settings > HQ link** with a one-time code from HQ (docs/17, `docs/manuals/03-branch-server-installation.md`).

## 2. First install

Needs: Windows 10 or 11, **Node.js 22 or newer installed for all users**, and the project folder (for example `C:\POS-app`).

1. In the project folder, in a normal terminal:
   ```
   npm install
   npm run build
   ```
2. Plug in the **backup drive** (a USB disk, or a folder that syncs to the cloud) and note its letter, for example `E:`.
3. Open PowerShell **as Administrator** (right-click, Run as administrator), go to the project folder, and run:
   ```
   powershell -ExecutionPolicy Bypass -File branch-server\scripts\windows\install-service.ps1 -BackupDir C:\POS\backups -BackupCopyDir E:\POS-backups
   ```
   It asks for a **backup passphrase**. Choose one of at least 12 characters, **write it on paper and keep it away from the PC**. Without it no backup can be restored and nobody can recover it for you.
   Add `-DryRun` first to see what it will do without changing anything.
4. Create the first admin account:
   ```
   cd branch-server
   set DATABASE_PATH=C:\POS\pos.db
   npm run create-admin -- admin "a-long-password"
   ```
5. Open `http://localhost:3000` and sign in.
6. Make the browser open it by itself at sign-in, full screen: put a shortcut to
   `"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk http://localhost:3000 --edge-kiosk-type=fullscreen`
   in the Startup folder (`Win+R`, `shell:startup`).

The install makes a Windows scheduled task called **Darwish POS** (the name the script uses, whichever customer it is installed for). It starts when Windows starts (before anyone signs in) and a small launcher starts the server again, a few seconds later, whenever it stops. Settings live in `C:\POS\service.env` (readable only by administrators: it holds the login secret and the backup passphrase). To change a setting, edit that file and restart the PC (or `Stop-ScheduledTask` then `Start-ScheduledTask` on `Darwish POS`). Logs are in `C:\POS\logs\`.

To remove it: `install-service.ps1 -Uninstall`. Your data and backups are left alone.

### The printer

The server runs as the SYSTEM account, which can only use printers installed **for all users**. Install the USB printer from Windows' "Printers & scanners" as a local printer, then sign in as the admin and open **Menu → Settings**. Type the printer's exact name, set the receipt width (42 for an 80 mm printer, 32 for 58 mm), press **Save settings**, then **Print a test slip**. The slip shows the shop header, a long item name that wraps, an Arabic name (it must come out as readable English letters), and a ruler as wide as the receipt, so you can see at once whether the printer cuts the line off. Tick "Also open the cash drawer" to test the drawer. If the slip prints when you are signed in at the PC but not from the server, the printer is not installed for all users.

### The till's own server (a till that is a different PC from the branch server)

A till PC runs one small program of its own, which serves the till screens and passes everything to the branch server, so the PC needs only the `till/` folder (copy that one folder, nothing else from the project):

1. Install Node.js 22 or newer, then in the `till` folder run `npm install` and `npm run build` (the internet is needed once).
2. `npm run serve` starts it. Open `http://localhost:8080` in the browser on that PC. (`PORT` and `HOST` change where it listens, `TILL_DATA_DIR` where it keeps its settings, `BRANCH_SERVER_URL` gives the first branch server address.)
3. The first time the sign-in page says it cannot reach the server: press **Check the branch server address**, type the branch server PC's address on the shop network with the port (for example `192.168.1.10:3000`), press **Test connection**, then **Save**. Later it is under **Settings → Branch server**.
4. The branch server must accept that address: put the name or number you typed into its `ALLOWED_HOSTS` (the test says "does not accept this address" otherwise). Then add this till under **Settings → Tills** as usual.

**To have it start by itself when the PC starts** (instead of `npm run serve` by hand), in a PowerShell opened as Administrator in the project folder, after `npm install` and `npm run build`: `powershell -ExecutionPolicy Bypass -File till\scripts\windows\install-till-server.ps1 [-BranchServer 192.168.1.10:3000]` (add `-DryRun` first to see the steps; `-DataDir` default `C:\POS\till`, `-Port` default 8080, `-AllowedHosts` extra names). It makes the data folder (readable only by administrators and SYSTEM: it holds a sale that could not be sent yet and the hardware choices), registers a startup task **Darwish POS till** that runs as SYSTEM (so it can use the printers installed for all users and the COM ports) and restarts the server if it stops, starts it, and waits until `http://127.0.0.1:8080/till/health` answers. Then open `http://localhost:8080` in the browser. It never listens on the network: only on this PC. Logs: `C:\POS\till\logs\till.log`, `till.err.log` and `launcher.log` (a held port is said there: "port 8080 is held by ..."). `-Uninstall` removes the task and stops only the till server (the data folder is left). **If the print agent is installed on this PC too, both must use the same `-DataDir`** (it is the default for both), or the Hardware page and the agent will not see each other's choices. Design and limits: `docs/11-multi-branch.md` §8.4. **The install itself (the scheduled task, the SYSTEM account) has not been run on a real till PC**; the launcher was run for real from a temp folder (starts, answers, starts again after being killed, waits for a held port, replaces a server left running by an earlier start).

### A print agent (the printer is on another PC than the server)

Skip this if the receipt printer is on the same PC as the server (the shop as it was). When a till is a different PC from the server, the server cannot reach that PC's USB printer, so that till runs a **print agent**. It connects out to the server (nothing is opened on the till PC), prints the till's receipts and says whether each came out. The cash drawer pulse and the DUPLICATE rule still come from the server.

1. Install the USB printer in Windows on the till PC as an ordinary local printer, and note its exact name.
2. As the admin: **Menu → Settings → Tills**, find the till, press **Use a print agent**, then **Agent code**. The page shows the one-time command (valid 30 minutes, works once).
3. On the till PC, in the project folder (after `npm install`), in a PowerShell opened as Administrator, run: `powershell -ExecutionPolicy Bypass -File till\scripts\windows\install-print-agent.ps1 -Server http://<server address>:3000 -Code XXXXX-XXXXX [-Printer "<printer name>"]` (add `-DryRun` first to see the steps; `-Printer` is optional now: leave it out and choose the printer on the till's **Settings → Hardware** page, see "Hardware on a till PC"; `-TillDataDir` is the folder the till's own server keeps `hardware.json` in, default `C:\POS\till`, and the agent reads that same folder, so start the till's server with `TILL_DATA_DIR=C:\POS\till`). It trades the code for the agent's own token, saves it with the printer name in `C:\POS\agent\agent.json` (readable only by administrators and SYSTEM: **keep that file private**, whoever has it can fetch that till's receipts), and registers a startup task "Darwish POS print agent" that starts at boot and restarts the agent if it stops. By hand instead: `npm run print-agent --prefix till/agent -- enrol ...` then `-- run`.
4. It keeps retrying if the server is away. If the admin disconnects it (Settings > Tills > Disconnect the agent) it stops for good with a clear message in `C:\POS\agent\logs\launcher.log`; ask for a new code and run the script again. `-Uninstall` removes the task. Logs: `C:\POS\agent\logs\agent.log`.
5. Settings → Tills shows **Print agent: online** while it is running. Sell something and check the receipt comes out and the drawer opens on the first print.

If the agent is off or the printer PC is down, the till waits about 15 seconds, then offers **Retry** and **Print in browser**; the waiting job is cancelled so it cannot print later on top of a browser print. For an https server with its own certificate, set `NODE_EXTRA_CA_CERTS` to the certificate file on the till PC. **This has not been run against a real printer yet** (see "What has not been run").

### Hardware on a till PC (printer, cash drawer, barcode scanner)

Each till PC has its own **Settings → Hardware** page (admin only, and only on the till PC itself: the hardware is plugged into that PC). It decides how the receipt printer, the cash drawer and the barcode scanner are connected. Design and limits: `docs/19-till-hardware.md`. **A till with nothing set works exactly as before**: the branch server prints through its own printer name and a keyboard scanner needs nothing, so skip all of this for a one-PC shop that already prints.

The choices are saved in `hardware.json` in the till's data folder (`TILL_DATA_DIR`). The print agent reads the printer and drawer from it for every receipt (a change needs no restart); it matters only for a till that prints through its print agent. **Receipts printed by the branch server itself keep using the printer name in Settings → Shop and receipts.**

| | What you can choose | Notes |
|---|---|---|
| **Printer** | **USB: a printer installed in Windows** (pick it from the list) · **COM port** (USB-serial, or a Bluetooth printer after pairing it in Windows, which gives it a COM port) · **Network (LAN)**: its address and port (usually 9100) | Most USB printers are the first kind. A COM port needs the speed to match the printer. A network address must be on the shop network (10.x, 172.16 to 31.x, 192.168.x) |
| **Cash drawer** | **Through the printer** (the drawer cable goes into the printer: choose pin 2 or 5 and the pulse length) · its own **COM port** · **Network** | Pin 2 at 50 ms is what the server always sent. If the drawer does not open, try pin 5, then a longer pulse. The till still decides **when** it opens (a sale that took cash, never a reprint) |
| **Barcode scanner** | **Keyboard** (USB or Bluetooth: nothing to set up) · **COM port** · **Network** | Set the scanner to end each code with Enter. A serial scan goes the same way a keyboard scan does |

**Not supported:** Bluetooth Low Energy printers, a scanner that connects to the till by itself over the network, printers that do not understand ESC/POS (some printers, for example, ship in their own command set and need an "ESC/POS emulation" setting switched on: check the manual of the model).

**What to find out about any printer model before the day** (the printer model is still an open question, `docs/QUESTIONS.md`): that it speaks ESC/POS; its paper width (80 mm is 42 columns, 58 mm is 32: Settings → Shop and receipts); how it connects (USB, serial, network) and, for serial, its speed (the self-test slip usually prints it); for network, its address (also on the self-test slip: a new printer may have a fixed address on another network that must be changed first); which pin the drawer cable uses; whether the cutter works. Buy the drawer with the printer and check the cable fits its drawer port.

**First-till hardware checklist** (do it once on the real till PC, before the first sale; none of it has been done on real hardware yet):

1. Install the printer in Windows **for all users** (or note its COM port or its network address). Print Windows' own test page, so you know the printer and cable work before the POS is involved.
2. Open **Settings → Hardware** on that PC as the admin. Choose how the printer is connected, press **Test print** (a slip with a cut must come out), then **Save**.
3. **Cash drawer:** choose how it is opened, press **Test drawer** (it must pop open). If not, other pin, then a longer pulse. **Save**.
4. **Scanner:** a keyboard scanner: press **Test scan** and scan a real product. A COM or network scanner: choose it, **Test scan**, scan, **Save**, and look for "Reading the scanner: connected". If nothing is read, check the end-of-line setting and the speed.
5. Run the read-only check: `npm run check-hardware --prefix till` (set `TILL_DATA_DIR` first if the till's server uses another folder; add `-- --config C:\POS\agent\agent.json` to check the agent file). It passes when every device that is set can be found: the printer is installed, the COM ports exist, the network devices answer. It never prints, never opens the drawer and never reads the scanner: those are the test buttons. **FAIL means do not open the shop like this.**
6. Sell a real item for cash: the receipt prints, the drawer opens on the first print only, a reprint says DUPLICATE and does not open it, the scan puts the product in the cart.
7. **Pull the USB cable (or switch the printer off) and sell again.** The sale must still go through and the till must offer Retry or Print in browser. Plug it back in and press Retry. Do the same with the drawer cable.
8. Restart the PC and check all of it still works without anyone signing in to anything but the till (the print agent and the till's server both start by themselves, once their startup tasks are installed).
9. Keep a spare printer and a drawer key at the till.

| Sign | Look at |
|---|---|
| Test print says the printer was not found | The Windows name changed or it is not installed for all users; choose it again from the list. For a COM port, the number changes if the device is plugged into another socket |
| A COM port "cannot be opened" | Another program holds it (a COM port has one user), or the device is unplugged or not paired. Close the other program |
| The slip prints but the drawer does not open | Pin 2 or 5 and the pulse length; whether the drawer cable is in the printer's drawer port and the drawer is not locked |
| Characters on the slip are wrong | The receipts are plain English letters on purpose; if even those are wrong, the printer is probably not in ESC/POS mode |
| The scanner reads but the till does nothing | A COM or network scanner: is it "connected" on the Hardware page? Is the page open on the till PC itself? A keyboard scanner: click away from any text box and scan again |
| A scanner types the code but without pressing Enter | Set it to add Enter (a carriage return) after each code |

### Trying a project on this PC (`run.bat`)

For trying and developing, not for a shop: each project has a `run.bat` you can double-click. It checks Node.js 22 or newer, installs the requirements the first time (the internet is needed once), prepares a database where one is needed, and starts the project's **backend and its screen together in one window**. Every line is marked with the part it came from, **Ctrl+C stops everything**, and if one part stops by itself the others are stopped too. It says plainly when a port is already taken. `RUNNER_NO_BROWSER=1` keeps the browser from opening.

| Project | Starts | Notes |
|---|---|---|
| `till\run.bat` | the till's own server (`http://127.0.0.1:8080`) and the till screens with hot reload (`http://localhost:5173`) | The screens reach the branch server at `127.0.0.1:3000` (`BRANCH_SERVER_URL` or `API_URL` change it) and the till's own server (hardware, the sale in doubt, the catalog copy) through `/till`. It tells you when no branch server answers on this PC |
| `branch-server\run.bat` | the branch server (`http://127.0.0.1:3000`) and, if the `till` folder is next to it, the till screens (`http://localhost:5173`) | A branch server has no screen of its own, its screens are the till's. The first time it asks for the admin password (`RUNNER_PASSWORD`, at least 8 characters; Enter gives `admin12345`). Both `till` and `branch-server` use port 5173 for the screens, so start only one of them |
| `cloud-hq\run.bat` | HQ (`http://127.0.0.1:4000`) and the HQ screen with hot reload (`http://localhost:5174`) | The first time it makes an HQ admin, user name `admin` (`RUNNER_PASSWORD`, at least 12 characters; Enter gives `admin-password-12`) |

Each project carries its own copy of the launcher (`scripts\run-dev.mjs`), so a project still runs alone. The whole chain at once is `npm run dev:chain` at the top level. **Run for real here:** each of the three came up, answered through its screen's proxy and left no port taken after it was stopped.

### The exchange rate

Every sale uses the rate in force when it is made, and old sales keep theirs forever. The admin sets it at **Menu → Exchange rate** (or by pressing the `1$ = ... LL` chip at the top of the screen). Do this first thing each day the rate moves. A new rate that differs from the old one by more than 10% asks "Is that right?" first, because an extra zero is the usual mistake. A rate can also be set to start later.

### The first day

A fresh customer (no legacy data) skips the importer: import the product CSV at HQ (or at the branch if it is not connected), then add the users and open the register with the opening cash. The paragraph below is the Darwish cut-over.

**Darwish Market only:** bring the old data over with the importer (`docs/01-data-analysis.md`; the whole procedure, with a rehearsal that must pass first, is `docs/10-cutover.md`), set passwords for the imported users (**Menu → Users**, admin only: add people, give a first password that they must replace on first sign-in, set or remove a cashier's PIN, switch someone off), set the printer and the exchange rate (above), and close the imported open register before the first real day. See the owner-review list in `docs/plan.md`.

### Product pictures

The importer copies the pictures products use from the old `Uploads` folder into `C:\POS\uploads` (a folder beside the database), under new names made from each picture's content. **Keep the old `Uploads` folder as it is** (the importer only reads it): it also holds 418 pictures no product uses, which you may want to give to products later. A manager sets, replaces or removes a picture in the product form (Menu → Products → Edit), up to 5 MB, JPEG, PNG, GIF, WebP or AVIF. Pictures show in the product list and in the till's search.

Run the importer with the database somewhere other than next to the old `Uploads` folder: on Windows `Uploads` and `uploads` are the same folder, and the importer refuses to run if they would be.

### A tablet or second PC

A tablet (or a second PC) can use the till over the shop's network **only with HTTPS**: without it the sign-in and the session would cross the Wi-Fi in the clear (`docs/08-security-review.md`, risk 2).

1. **Make a certificate** for this PC (once; it lasts 825 days, then repeat). Replace `192.168.1.10` with the PC's address on the shop network and `till` with the name you will type on the tablet:

   `openssl req -x509 -newkey rsa:2048 -nodes -keyout C:\POS\key.pem -out C:\POS\cert.pem -days 825 -subj "/CN=till" -addext "subjectAltName=DNS:till,IP:192.168.1.10"`

   (`openssl` comes with Git for Windows. A tool such as `mkcert` does the same and also makes the certificate trusted on the PC.)
2. **Install with it:** `install-service.ps1 ... -TlsCert C:\POS\cert.pem -TlsKey C:\POS\key.pem`, or add `TLS_CERT=` and `TLS_KEY=` (both) to `C:\POS\service.env` and restart the task. The server then speaks HTTPS only, marks the sign-in cookie Secure and sends `Strict-Transport-Security`.
3. **Let the network reach it:** in the same file set `HOST=0.0.0.0` and `ALLOWED_HOSTS=till,192.168.1.10` (the names and addresses the tablet will use; anything else is refused), and allow the port in the Windows firewall for the private network only.
4. **Trust the certificate on the tablet:** open `https://till:3000` once, and install `cert.pem` as a trusted certificate in the tablet's settings (the exact steps depend on the tablet). Until it is trusted the browser warns, and the offline copy of the app (service worker) will not install.

A tablet or second PC is **its own till**, with its own register and cash drawer count: add it under **Menu > Settings > Tills** (give it a name, then on the tablet sign in as the admin and type the code the page shows). **Do the till you already use first**: ask for a code for "Till 1" and enter it on that PC, and only then add the others, because once a second till exists a device that has not been set up cannot sell. Each till opens and closes its own register. The cart store is per browser. The browser tests run the till screens on a 1024 x 768 touch screen (`tablet-1024x768`).

## 3. Backups

**What happens:** every day from `BACKUP_AT` (default 02:00, shop time) the server makes a safe copy of the database while the shop keeps selling, checks it, encrypts it, writes it to `BACKUP_DIR` and copies it to `BACKUP_COPY_DIR`. If the PC was off at that hour, the backup is made as soon as it is back on. The newest `BACKUP_KEEP` (30) are kept in each place.

**Where you see it:** Menu → **Backups** (admin only) shows the latest backup, whether the last attempt worked, and has a **Back up now** button. If the newest backup is more than 36 hours old, every manager sees a red **Backup overdue** chip at the top of the screen. If you see it, look at the Backups page and at `C:\POS\logs\api.err.log`: the usual causes are the USB drive unplugged or a full disk.

**Settings** (in `C:\POS\service.env`):

| Setting | Meaning |
|---|---|
| `BACKUP_DIR` | Main folder. Without it there are no automatic backups |
| `BACKUP_COPY_DIR` | Second place: an external drive, or a folder that syncs offsite. **A backup on the same disk does not survive the disk failing** |
| `BACKUP_PASSPHRASE` | Encrypts every backup (AES-256-GCM). At least 12 characters. Without it backups are plain database files |
| `BACKUP_AT` | Time of day, `HH:MM` |
| `BACKUP_KEEP` | How many to keep in each folder |

If the second copy cannot be written (drive missing), the backup in the main folder still counts and the failure is reported on the Backups page.

**Pictures are backed up too.** Each backup also copies any product pictures the backup folders do not have yet into an `uploads` folder inside them (and inside the second copy). A picture never changes, so only new ones are copied and each backup stays quick. The pictures are **not encrypted** (they are not secret) and are **not removed** when old database backups are, so the `uploads` folder only grows, by the size of the pictures you add.

**Make one by hand** (safe while the shop is open):
```
cd branch-server
npm run backup -- --to E:\POS-backups
```

### Backups on PostgreSQL or MySQL/MariaDB, and moving between engines (docs/25 §5)

When the server runs on PostgreSQL or MySQL/MariaDB (`DB_ENGINE` in `service.env`) the program writes the backup itself, as **rows**: `pos-YYYYMMDD-HHMMSS.dump.gz` (`.dump.gz.enc` when `BACKUP_PASSPHRASE` is set, the same encryption). **Nothing has to be installed** (no `pg_dump`, no `mysqldump`). It reads one consistent moment while the tills keep selling, then reads the finished file back and adds up every table before the backup counts. The settings, the daily run, the second copy, the pictures, the Backups page and **Back up now** are the same as above; `npm run backup` takes one by hand.

**Restore** is the same too: the Backups page (**Restore** on a `.dump.gz` file), or `npm run restore -- --from <file> [--force]` with the service stopped. The whole backup is read and checked **before** anything is touched; a copy of the data as it is now is written to `BACKUP_DIR`; the tables are rebuilt and loaded; and if the load fails the copy is loaded instead, so the database is never left empty. A restored database forgets its identity towards HQ, as a restored SQLite file does (docs/24).

**Moving a shop from one engine to another** (for example SQLite to PostgreSQL) is a backup and a restore with the settings changed in between:

1. Stop nothing yet: take a backup with the OLD settings (`npm run backup -- --to E:\POS-backups`).
2. Stop the service. Make an **empty database** on the new engine and put its `DB_*` settings in `service.env` (`DB_ENGINE`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`).
3. `npm run restore -- --from E:\POS-backups\pos-....db.enc` (a SQLite backup file works here too: it is opened and written out as rows first). Start the service and check a recent sale.
4. To go back to SQLite: take a backup on the server engine, set `DB_ENGINE` back, and restore the `.dump.gz` the same way (a new SQLite file is built and loaded; an old one is kept as `.before-restore-<time>`).

A SQLite backup (`.db`) and a backup of rows (`.dump.gz`) restore **only into the kind of database they came from from the Backups page**; the restore command is the way across. Test: `tests/db/logical.test.ts` and `tests/db/backup-move.test.ts` (every table equal after a move, Arabic names included).

## 4. Restoring (and the drill)

**Do this drill once, now, and then every quarter.** A backup you have never restored is a hope, not a backup.

On a second PC (or the same one, into a different file) with the project installed:

1. Copy a backup file (`pos-YYYYMMDD-HHMMSS.db.enc`) to that PC.
2. Set the passphrase and restore into a **new** file:
   ```
   cd branch-server
   set BACKUP_PASSPHRASE=the passphrase from the paper
   npm run restore -- --from D:\copy\pos-20261020-020000.db.enc --db D:\drill\pos.db
   ```
3. Start a server on it (`set DATABASE_PATH=D:\drill\pos.db`, `set PORT=3100`, `npm start`), open `http://localhost:3100`, sign in, and look at yesterday's sales.

The restore also puts back the product pictures: it takes the `uploads` folder that sits beside the backup file (keep the two together when you copy a backup) and copies into `D:\drill\uploads` the pictures that are not there yet. It says how many it put back.

**From the screen:** Settings → Backups lists the backups; **Restore** on a file (after a confirmation) checks it, backs up the data as it is now, stops the server, and the launcher (the Darwish POS task, `scripts\runner.bat` or `npm run dev`) starts it again with the backup in place. The old database file is kept as `pos.db.before-restore-<time>`. Without `BACKUP_DIR`, a test run (not production) keeps its backups in the `backups` folder of the project.

**A real disaster in a CHAIN (the branch is connected to HQ):** the history is at HQ, up to the last thing the branch sent, so the way back is to **replace the server from HQ** rather than to restore last night's file: install a FRESH server on the new PC (manual 3), then an HQ admin presses **Replace server** on that branch (HQ → Branches) and types the code it shows at the new server (Settings → HQ link → "I have a one-time code from HQ"). The new server takes the branch's sales, stock, customers and registers back from HQ and records nothing until that has finished (`docs/24`). **The shop's accounts, tills and settings are not at HQ**: make the admin on the first-run page, add the users and tills again, and type the shop's details. **Do not restore an old backup file over a connected branch and carry on selling:** HQ then refuses that server (it is not the one it knew), because the sales it would make would take numbers HQ already has. **If you have a backup of the old PC** (even a day old), use it for the accounts, tills and settings: on the fresh server, with the service stopped and BEFORE the first-run page, run `npm run adopt-backup -- --from <backup file>` (set `BACKUP_PASSPHRASE` if it is encrypted); start the service, sign in with the old password, then press Replace server at HQ and type the code as above. The tills keep working without enrolling again, and the sales come from HQ (not from the backup), so nothing is mixed (`docs/24` §10). It refuses a server that already has accounts or history.

**A real disaster** (the branch server PC died; a shop that is NOT in a chain, or any shop with a backup): install on the new PC as in section 2, **stop the Darwish POS task**, then restore into `C:\POS\pos.db` with `--force`, start the task again, and check a recent sale before opening the shop.

What restore guarantees:

- the file is decrypted and checked **before** anything on the PC is touched; a wrong passphrase, a damaged file or a file that is not a POS database changes nothing,
- without `--force` it refuses to replace an existing database,
- with `--force` the old database is kept beside the new one as `pos.db.before-restore-<time>`, never deleted,
- **stop the service first.** The server owns the database file; restoring under a running server is not supported.

Anything sold after the last backup is not in it. With a nightly backup that is at most a day of sales; the paper receipts and the printed Z-report are the way to re-enter them.

## 5. Updating the software

1. Run `npm run backup` (or press **Back up now**).
2. Stop the task, replace the project files, run `npm install` and `npm run build`, start the task.
3. The server brings the database up to date by itself the first time it starts (new numbered migrations are applied once). Check the Backups page and a recent sale.

**What protects an upgrade (the branch server and HQ alike):**

- **A copy before the first change.** When the new software finds migrations still to apply on a database that already has data, it first writes a consistent copy of the database into a `pre-upgrade` folder beside the database file (`pre-upgrade-<date>-<time>-<last migration it had>.db`, the newest 5 are kept). It is a plain SQLite file, not encrypted (it sits next to the database it copies, so it is as private as that file). A brand new database and a normal restart of the same version make no copy. If the copy cannot be written, **nothing is changed** and the server does not start.
- **A failed migration changes nothing.** Each migration runs in one transaction, so a failure leaves the database exactly as it was, and the server stops with the error.
- **Old software refuses a newer database.** If the database holds migrations this software does not know (somebody put the previous version back after an upgrade, or restored a file from a newer install), the server prints "This database was upgraded by a newer version of the software..." and exits with code 1 without changing anything. Install the newer software again, or go back (below).

**Upgrading a chain (several servers):** HQ first, then the branches, one at a time.
1. Upgrade HQ (its own backup first). A new HQ still accepts the branches' previous sync protocol, so every branch keeps working and syncing while the rest wait their turn.
2. Upgrade each branch server in a quiet hour. Its tills keep their screens but cannot sell while the server restarts, so do it when the shop is shut or slow (a few minutes).
3. On HQ's overview, a branch that has not been upgraded yet shows **older version** (still works); one HQ no longer accepts shows **too old** and exchanges nothing with HQ until it is upgraded (its tills still sell and nothing is lost: the records wait and travel afterwards).
4. A branch that is newer than HQ (somebody upgraded a branch first) stops by itself with "HQ is older than this branch server. Upgrade HQ first"; it carries on by itself as soon as HQ is upgraded. Nothing is lost.
How the versions are told apart: `docs/12` §33.

**Going back after a bad upgrade:** stop the task, put the old software back, and restore the `pre-upgrade` copy named for the migration the old software knows: `npm run restore --prefix branch-server -- --from <the file> --db <path to pos.db> --force` (HQ: `--prefix cloud-hq`). Anything sold after the upgrade is not in that copy, so go back only if the upgrade is the problem and the shop has not sold much since. The nightly backup is the other way back.

## 6. When something is wrong

| Sign | Look at |
|---|---|
| The browser shows nothing at `localhost:3000` | `C:\POS\logs\api.err.log` and `launcher.log`. `Get-ScheduledTask 'Darwish POS'` should say Running |
| "The port is held by something that is not ours" in `launcher.log` | Another program uses port 3000. Close it, or change `PORT` in `service.env` |
| Backup overdue | Backups page; is the USB drive plugged in? is the disk full? |
| Receipts do not print from the till but do from the browser | The printer must be installed for all users (section 2, The printer) |
| The printer, drawer or scanner of a till PC does not work | Settings → Hardware on that PC, and `npm run check-hardware --prefix till` (section 2, Hardware on a till PC) |
| Power cut | The shop keeps its data: every sale is saved in one step before the receipt prints. Buy a UPS anyway: it lets the PC shut down cleanly |

## What has not been run on a real till PC

**Run on the development PC before a pilot (2026-12-05):** `npm run test:sandbox` (each project copied alone, installed and run, the chain driven over HTTP: 17 of 17 steps ok) and `npm run drill:restore` (a year-long shop restored from HQ: passed). `npm run check-hardware` ran with nothing configured and passed. These prove the software installs and works from a clean copy; they say nothing about the equipment below.

The backup, the encryption, the restore drill (run as separate command-line processes), the scheduler's timing rules, the production start with the web app served by the server, and the install script's dry run are all tested. **The install itself (the scheduled task, the SYSTEM account, the printer from that account) has not been run on a real till PC**: do it with `-DryRun` first, and check printing from the server on the day it is installed. The scheduled task is used instead of a Windows service to avoid adding a service wrapper; it behaves the same for the owner (starts at boot, restarts on failure).

**Also not run on real hardware (built and tested with fakes and a real server in tests):** the **Settings → Hardware** page and everything behind it (a Windows printer, a COM port or a network printer; the drawer's pin and pulse; a COM or network scanner; `check-hardware`): only the lists of Windows printers and COM ports and the check itself have run on a real PC, nothing was sent to a real printer, drawer or scanner, and the two PowerShell COM scripts were only parsed (`docs/19`); several tills on separate PCs (terminal enrolment, one register each, the device tokens), the **print agent** against a real USB printer, the Windows spooler from the agent and the **cash drawer pulse** (the agent was tested with fake printers; the spooler code is the same as the server's), the agent's startup scripts (`install-print-agent.ps1` and `run-print-agent.ps1` were only parsed and run with `-DryRun`), the ping through a real shop network (and any proxy that blocks short calls), and the reports worker on the shop PC. Do each of these once on the real equipment, with the real printer and a real second till, before the first real day with more than one till.
