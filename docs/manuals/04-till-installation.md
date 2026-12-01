# 04 · Installing a till

**Written for:** the installer, working at a shop, one till PC at a time. A till is the PC where the cashier sells: a screen, a receipt printer, a cash drawer and a barcode scanner. Each till has **its own register and its own cash drawer count**.

**Time:** about 45 minutes for the first till, 30 for each next one, plus the time to test the printer and drawer.

**Do first:** [manual 3](03-branch-server-installation.md) (the shop's branch server must be installed, with its first admin). In a chain, also [manual 2](02-hq-installation.md).

**Status of this manual:** the till program was started and checked against a running branch server (it answered its health check, served the screens to a browser and passed calls through to the server), and the install scripts were run with `-DryRun` and parsed. **Not done yet:** the install itself on a real till PC (the scheduled task, the SYSTEM account), and **everything that touches real hardware: a real printer, drawer and scanner have never been used with this system**. Part 5 and the opening-day checklist are where the real equipment is proved. Steps in the untested group say so.

## Part 1 · What you need

- The till PC and its equipment ([manual 1](01-machine-specifications.md)), switched on, and you signed in as a Windows **administrator**.
- The shop's **branch server address**: the PC's fixed address and the port, for example `192.168.1.10:3000` (if this PC is also the branch server: `127.0.0.1:3000`).
- A way to sign in as the shop's **admin** (the account made in manual 3, Part 5).
- The folder `till`, packed with `npm run pack:project -- till D:\transfer` (see the [index](README.md), section 4), on a USB stick. **That is the only folder this PC needs.**
- The **receipt printer, cash drawer and scanner**, with their cables, and the printer's driver or manual.

## Part 2 · Prepare the PC

1. Windows is up to date, the time zone is **(UTC+02:00) Beirut**, **Set time automatically** is on, and the Windows Update **active hours** are the shop's opening hours.
2. **Never sleep:** Settings → System → Power → **Screen and sleep**: **Never**.
3. **Install Node.js** (LTS, 22 or newer): download the Windows installer (`.msi`, 64-bit) from nodejs.org, **keep every default**, then in a **new** PowerShell:

   ```
   node --version
   ```

   **You should see:** `v22.…` or higher. (Yes, a till PC needs Node.js: the till program that serves the screens runs on it.)
4. **Install a browser:** Microsoft Edge (already on Windows 11) or Google Chrome, current version.
5. **Copy the folder** `till` to `C:\POS-app\till` (the file `C:\POS-app\till\package.json` must exist).
6. **Check the network:** can this PC reach the branch server? In PowerShell (use the server's real address and port):

   ```
   Test-NetConnection 192.168.1.10 -Port 3000
   ```

   **You should see:** `TcpTestSucceeded : True`. If not, stop and fix it with [manual 3](03-branch-server-installation.md), Part 4 (the server must listen on the network, allow the port, and have this address in `ALLOWED_HOSTS`).

## Part 3 · Install the till program

1. In PowerShell:

   ```
   cd C:\POS-app\till
   npm install
   npm run build
   ```

   The internet is needed (a few minutes). Lines starting `npm warn` are normal. **You should see:** `added … packages`, then `built in …`, and no `npm error`. `npm run build` makes the till screens.

2. Open **PowerShell as Administrator** and go to the folder:

   ```
   cd C:\POS-app\till
   ```

3. **Look first** (changes nothing), using the branch server's address:

   ```
   powershell -ExecutionPolicy Bypass -File scripts\windows\install-till-server.ps1 -DryRun -BranchServer 192.168.1.10:3000
   ```

4. **Install:** the same command **without** `-DryRun`:

   ```
   powershell -ExecutionPolicy Bypass -File scripts\windows\install-till-server.ps1 -BranchServer 192.168.1.10:3000
   ```

   It makes the data folder `C:\POS\till` (only administrators and the system can read it: it holds a sale that could not be sent yet, the copy of the products, and the hardware choices), registers a scheduled task called **Darwish POS till** that starts when Windows starts and starts the program again if it stops, and waits until it answers.

   **You should see:** `The till server is running and will start by itself when this PC starts.` The program listens **on this PC only**: nothing on the network can reach it. If it says it did not answer within 30 seconds, read `C:\POS\till\logs\till.err.log` and `launcher.log` (a line `port 8080 is held by …` means another program uses the port).

   `-BranchServer` only gives the **first** address; it can be changed later on the till's own screen (Part 4, step 2). To try the till without installing it, `npm run serve` in the till folder does the same by hand.

5. **Check it:**

   ```
   Get-ScheduledTask 'Darwish POS till' | Select-Object TaskName, State
   (Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8080/till/health).Content
   ```

   **You should see:** `Running`, then `{"status":"ok","configured":true}`.

## Part 4 · Set this PC up as a till

1. Open the browser (Edge or Chrome) on this PC at **`http://localhost:8080`**. **You should see:** the sign-in screen. A message that the branch server cannot be reached is covered in step 2.
2. **If the screen says it cannot reach the server,** press **Check the branch server address**, type the address with the port (for example `192.168.1.10:3000`), press **Test connection**, then **Save**. **You should see:** `Connected: the branch server answered in … ms.` The messages tell what is wrong: *no branch server is running on that port*, *nothing answered in time* (check the address and that the server PC is on), *that server name is not known* (use the number), *does not accept this address* (add it to the server's `ALLOWED_HOSTS`, [manual 3](03-branch-server-installation.md), Part 4). Later it is under **Settings → Branch server**.
3. **Get a one-time code for this till.** On **any** till screen where the **admin** is signed in (or on this PC, for the very first till):
   - **The first till of the shop** (the one that already exists as **Till 1**): sign in as the admin → **Settings → Tills** → the row **Till 1** → **New code**.
   - **Another till:** **Settings → Tills → Add a till**, type a name (for example `Till 2` or `Back counter`), **Add**; the code is shown.

   The code **works once, for a few minutes, and is not shown again**: have the PC ready before you make it. **Set up the till you are already using first, then add the others**: once there is a second till, a PC that has not been set up cannot sell.
4. **On this PC**, on the sign-in screen press **Set up this computer as a till**:
   - **Step 1:** type the branch server's address, press **Test connection**, then **Next**.
   - **Step 2:** type the **admin's** username and password and the **Enrolment code**, then **Set up this computer**.

   (From **Settings → Tills** on this PC you can instead type the code in the box *This computer is not set up as a till*.)

   **You should see:** `This computer is now Till 2` (its name), then **Go to sign in**. **Settings → Tills** now lists this till as **Set up**.
5. **Sign in as a cashier** (a name and a password, or a PIN) and check the till screen opens, the **products are there**, and the **exchange-rate chip** at the top shows today's rate. In a chain the products and the rate come from HQ; if they are missing, the shop is not connected to HQ yet ([manual 3](03-branch-server-installation.md), Part 5).

**If the till never stops saying it is waiting for the branch server,** that is the design: **a till will not sell while it cannot reach its branch server** (it shows a message, keeps checking, and carries on by itself). The one sale in progress when the link drops is kept safely on this PC's disk and is sent when the link returns.

## Part 5 · The printer, the drawer and the scanner

**None of this has been tried on real equipment.** Do it once on the real till PC, in this order, **before the first sale**. The settings are in **Settings → Hardware**, which only works **on the till PC itself** (the equipment is plugged into it) and only for the **admin**. A till with nothing set here works as before: the branch server prints through the printer name in its own settings, and a keyboard-type scanner needs nothing.

### Which way will this till print?

| Where is the receipt printer? | What prints | Do |
|---|---|---|
| **On this same PC, and this PC is also the branch server** (a one-PC shop) | the branch server | Install the printer in Windows (step 1), then type its exact Windows name in **Settings → Shop and receipts** and set the receipt width. No print agent |
| **On this till PC, and the branch server is another PC** (every till of a multi-PC shop) | a small **print agent** on this PC | Steps 1 to 3, then the **print agent** below |

### 1. Install the printer in Windows

Install the USB printer from **Settings → Bluetooth & devices → Printers & scanners** as an **ordinary local printer, for all users**, with the maker's driver. Print Windows' own **test page** first, so you know the printer and the cable work before the POS is involved. Note the printer's **exact name**. (The server and the agent run as the system account, which can use only printers installed for all users; a printer added only for your own sign-in will not print.) A printer on a **COM port** or on the **network** is chosen in step 2 instead.

### 2. Tell the till about the equipment: Settings → Hardware

Sign in as the admin **on this PC** and open **Settings → Hardware**.

| | What you can choose | Notes |
|---|---|---|
| **Printer** | **USB: a printer installed in Windows** (pick it from the list) · **COM port** · **Network (LAN)**: its address and port (usually 9100) | A COM port needs the speed to match the printer. A network address must be on the shop network (`10.x`, `172.16` to `172.31`, `192.168.x`) |
| **Cash drawer** | **Through the printer** (the drawer cable plugs into the printer: choose pin 2 or pin 5 and the pulse length) · its own **COM port** · **Network** | **Pin 2 at 50 ms** is what the server has always sent. If the drawer does not open, try pin 5, then a longer pulse |
| **Barcode scanner** | **Keyboard** (USB or Bluetooth: nothing to set up) · **COM port** · **Network** | Set the scanner to **add Enter after each code** |

1. **Printer:** choose how it is connected, press **Test print**: **a slip with a cut must come out**. The test slip shows the shop header, a long item name that wraps, an Arabic name (it must come out as readable English letters), and a ruler as wide as the receipt, so you can see at once if the line is cut off. Then **Save**.
2. **Cash drawer:** choose how it is opened, press **Test drawer**: **it must pop open**. If not, try the other pin, then a longer pulse. **Save**.
3. **Scanner:** a keyboard scanner: press **Test scan** and scan a real product. A COM or network scanner: choose it, **Test scan**, scan, **Save**, and look for `Reading the scanner: connected`. If nothing is read, check the end-of-line setting and the speed.

### 3. The read-only check

In a normal PowerShell (the till's settings folder is the one the install made):

```
cd C:\POS-app\till
npm run check-hardware -- --data-dir C:\POS\till
```

If this PC has a **print agent**, add `--config C:POSagentagent.json` to the command, so it checks the agent file too (without an agent it only warns that there is none, which is fine). It passes when every device that is set can be found: the printer is installed, the COM ports exist, the network devices answer. It **never** prints, opens the drawer or reads the scanner (the test buttons do that). **`FAIL` means: do not open the shop like this.**

### The print agent (only when the printer is on this till PC and the branch server is elsewhere)

The agent connects **out** to the branch server (nothing is opened on this PC), prints this till's receipts, and says whether each came out. The cash drawer and the DUPLICATE rule still come from the server.

1. At a till where the **admin** is signed in: **Settings → Tills**, the row of **this** till → **Use a print agent**, then **Agent code**. The page shows a **one-time code** (valid 30 minutes, works once).
2. On **this** PC, in **PowerShell as Administrator**, in `C:\POS-app\till` (after `npm install`):

   ```
   powershell -ExecutionPolicy Bypass -File scripts\windows\install-print-agent.ps1 -DryRun -Server http://192.168.1.10:3000 -Code XXXXX-XXXXX
   ```

   Look at the steps, then run the same command **without** `-DryRun`. Add `-Printer "<the printer's exact Windows name>"` if you want to fix the printer here; leave it out to choose it on the Hardware page (the agent reads that choice again for every receipt). **`-TillDataDir` must be the same folder the till program uses** (default `C:\POS\till` for both: leave it alone).
3. It trades the code for its own token, saves it in `C:\POS\agent\agent.json` (**keep that file private**: whoever has it can fetch this till's receipts) and registers a startup task **Darwish POS print agent**. If the branch server is away it keeps retrying; if the admin disconnects it, it stops for good (ask for a new code and run the script again).
4. **Check:** **Settings → Tills** shows `Print agent: online` for this till. Logs: `C:\POS\agent\logs\agent.log` and `launcher.log`.
5. If the agent is off or the printer PC is down, the till waits about 15 seconds then offers **Retry** and **Print in browser**: a printer problem **never** stops or undoes a sale.

For an HTTPS branch server with its own certificate, set `NODE_EXTRA_CA_CERTS` to the certificate file on this PC (**not tried by us**).

### The tests that matter (do each one)

1. **A real sale for cash.** The receipt prints, the drawer opens **on the first print only**, and a **reprint** says **DUPLICATE** and does **not** open the drawer.
2. **Scan a real product:** it goes into the cart.
3. **Pull the printer's USB cable** (or switch it off) and sell again. **The sale must still go through**, and the till offers **Retry** or **Print in browser**. Plug it back in and press **Retry**. Do the same with the drawer's cable.
4. **Unplug this PC's network cable** for a minute: the till says it cannot reach the branch server and **stops taking sales**; plug it back and it carries on by itself.
5. **Restart the PC.** Everything should work again with nobody signing in to anything except the till (the till program and the print agent start by themselves).
6. Keep a **spare printer and a drawer key** at the till.

## Part 6 · Full-screen till on start-up

The till screens run in the browser, full screen, opened by itself:

1. Press **Win + R**, type `shell:startup`, press Enter. This opens the **Startup** folder.
2. Right-click inside it → **New → Shortcut**, and for the location type (Edge on Windows 11; use the path of Chrome if you use Chrome):

   ```
   "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk http://localhost:8080 --edge-kiosk-type=fullscreen
   ```

   Name it `Till` and finish. Open it once to test; **Alt + F4** closes it.
3. **Advice (not tested by us):** the Startup folder runs when the Windows user **signs in**. For a till that restarts by itself after a power cut, make that user sign in automatically (**Win + R → `netplwiz`**, untick "Users must enter a user name and password"), on a PC that only does the till.

## Part 7 · Updating a till

1. `Stop-ScheduledTask 'Darwish POS till'` (and `Stop-ScheduledTask 'Darwish POS print agent'` if there is an agent).
2. Replace the contents of `C:\POS-app\till` with the new packed folder, then in it `npm install` and `npm run build`.
3. `Start-ScheduledTask 'Darwish POS till'` (and the agent's). The data in `C:\POS\till` (the sale in doubt, the choices of Settings → Hardware) is kept.

A till stays on the older screens until its program is replaced, and a shop's tills work with the branch server as long as the two versions agree on their messages; update the **server first** ([manual 3](03-branch-server-installation.md), Part 9), then the tills.

## Part 8 · Removing a till

As Administrator in `C:\POS-app\till`: `powershell -ExecutionPolicy Bypass -File scripts\windows\install-till-server.ps1 -Uninstall`, and the same with `install-print-agent.ps1`. The data folders (`C:\POS\till`, `C:\POS\agent`) are **left alone**; delete them to remove everything. At the branch, **Settings → Tills → Disconnect** (or **Switch off**) retires the till.

## Part 9 · When something is wrong

| What you see | What to look at |
|---|---|
| The install script says Node.js is missing or too old | Part 2, step 3; open a **new** PowerShell |
| `npm install` fails with a long error mentioning `gyp` or `Visual Studio` | The packages normally download ready-made. Use the 64-bit LTS Node from nodejs.org, check the internet, run `npm install` again |
| "The till screens are not built" | Run `npm run build` in `C:\POS-app\till` |
| The browser at `localhost:8080` shows nothing | `C:\POS\till\logs\till.err.log` and `launcher.log`; `Get-ScheduledTask 'Darwish POS till'` should say `Running` |
| `port 8080 is held by …` in `launcher.log` | Another program uses the port: close it, or reinstall with `-Port` |
| "This computer is not set up as a till" | Part 4, steps 3 and 4 |
| "Does not accept this address" | Add that exact address or name to `ALLOWED_HOSTS` on the branch server ([manual 3](03-branch-server-installation.md), Part 4) and restart its task |
| The till says it cannot reach the branch server | The server PC is on and its task is `Running`; the cable; `Test-NetConnection <address> -Port 3000` (Part 2, step 6). **This is by design: no sales until it is back** |
| The code does not work | It works **once** and only for a few minutes: make a new one (**Settings → Tills → New code**) |
| The printer is "not found" on the test print | The Windows name changed, or the printer is not installed for **all users**: choose it again from the list. For a COM port, the number changes when the device is plugged into another socket |
| A COM port "cannot be opened" | Another program holds it (a COM port has one user), or the device is unplugged or not paired. Close the other program |
| The slip prints but the drawer does not open | The pin (2 or 5) and the pulse length; the drawer cable in the printer's drawer port; the drawer is not locked |
| Characters on the slip are wrong | The receipts are plain English letters on purpose; if even those are wrong, the printer is probably not in ESC/POS mode |
| The scanner reads but the till does nothing | A COM or network scanner: is it `connected` on the Hardware page? Is the page open on the till PC itself? A keyboard scanner: click away from any text box and scan again |
| A scanner types the code but without Enter | Set it to add Enter (a carriage return) after each code |
| **Print agent: offline** | The agent PC is on; `C:\POS\agent\logs\agent.log`; the agent's token file was not deleted; the admin did not disconnect it |
