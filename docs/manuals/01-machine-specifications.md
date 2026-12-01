# 01 · Machine specifications

**Written for:** whoever chooses, buys and prepares the PCs and the equipment, before the installer travels.

The system is light: the figures below come from measurements on a development PC, and the point of the specifications is **reliability** (an SSD, a wired network, a UPS), not speed. Each figure is marked **measured** (we saw it) or **advice** (our judgement, not something we measured). Nothing has been measured on a real shop PC yet; the opening-day checklist ([05](05-opening-day-checklist.md)) is where the real PC proves itself.

## 1. At a glance

| Machine | How many | Minimum | Recommended |
|---|---|---|---|
| **HQ** | 1 per customer | Windows 11 (or 10), or Windows Server (not tested), 64-bit; 2 cores; 4 GB RAM; 128 GB **SSD** | 4 cores; 8 GB RAM; 256 to 512 GB SSD, plus a **second disk** for backups; on a UPS; a public name and a TLS proxy (manual 2) |
| **Branch server PC** | 1 per shop | Windows 10/11, 64-bit; 2 cores; 4 GB RAM; 128 GB **SSD**; wired network | 4 cores; 8 GB RAM; 256 GB SSD; an **external backup drive**; **on a UPS**; a fixed address on the shop network |
| **Till PC** | 1 per till | Windows 10/11, 64-bit; dual-core; 4 GB RAM; a screen of at least **1366 × 768** | 8 GB RAM; SSD; a 15" touch screen; wired network |
| **Receipt printer** | 1 per till | 80 mm thermal, **ESC/POS** | 80 mm, USB, with an auto-cutter and a drawer port |
| **Cash drawer** | 1 per till | one that the printer can open | bought with the printer |
| **Barcode scanner** | 1 per till | USB, keyboard type, adds **Enter** after each code | the same, with a stand |

**A shop with one till** can use one PC for both the branch server and the till: give it the branch server specification (it is the larger one) and add the printer, drawer and scanner.

## 2. Software, on every machine

| Needed | Detail |
|---|---|
| **Windows 11, 64-bit** (Intel or AMD). Windows 10 (22H2) also works, but Microsoft no longer supports it, so do not choose it for a new install | The install scripts use Windows' scheduled tasks and PowerShell 5.1, which is built in. Windows on ARM and Linux are not supported by the scripts. |
| **Node.js 22 or newer** (the LTS version), installed **for all users** | Download the Windows installer (`.msi`, 64-bit) from nodejs.org and keep every default. The install scripts refuse an older version and say so. |
| **A browser on the till PCs**: Microsoft Edge or Google Chrome, current | The till screens run in it, full screen (kiosk mode). |
| **Internet, once, while installing** | `npm install` downloads the program's packages (about 200 MB per project, **measured**). After that the shop needs the internet only to talk to HQ; **a shop keeps selling with no internet**. |
| **The right time** | Windows time zone **(UTC+02:00) Beirut**, with **Set time automatically** on. Sales, shop days and reports are stamped with the PC's clock. |

**Advice:** Windows will restart by itself to finish updates. A restart takes the shop's tills down for a few minutes, so in **Settings → Windows Update → Advanced options** set the **active hours** to the shop's opening hours, and turn **Notify me when a restart is required** on. The programs start again by themselves after a restart (they run as scheduled tasks), but a restart in the middle of a busy hour still costs sales.

## 3. HQ

- **What it needs:** a PC that is on all day, with an SSD, reachable from every branch by one internet name (for example `hq.yourshop.com`). HQ holds the whole chain's catalog, every branch's sales and, if you use it, the staff and payroll. **It is the most important machine to back up** (see section 6).
- **CPU and memory:** HQ ran at about **115 to 145 MB** of memory with two or three branches connected (**measured**, 7-minute trial). With ten branches it will use more; **advice:** 8 GB gives plenty of room.
- **Where it can live:** an office PC with a fixed internet address, or a rented **Windows** server (a small one is enough). HQ speaks plain HTTP and is meant to sit behind a **TLS proxy**; the proxy needs ports 80 and 443 reachable from the internet (manual 2, Part 2).
- **Power:** on a UPS if it is a PC in an office. A rented server has its own.

## 4. Branch server PC

- **What it needs:** to be switched on whenever the shop is open, and reachable by every till on the shop's network. **A dead branch server stops every till in that shop** (a till will not sell without it), so this is the machine to spend money on: an SSD, a UPS, a wired cable.
- **CPU:** the server is one busy thread. A laptop-class SSD PC gave way at roughly **150 to 270 sales a second** (**measured**), and a real shop sells about **1.5 a second**. So a modest PC is plenty; do not buy for speed.
- **Memory:** **145 to 245 MB** (**measured**). The rest of the RAM is for Windows, and for the browser if the PC is also a till.
- **The disk is what limits it.** Every sale is saved to disk and **flushed** before the till is told "done", so a power cut can never lose a sale. That flush is what the server spends its time on: **about 1.1 to 1.7 ms per sale on an SSD** (**measured**). **Advice (not measured):** a hard disk (HDD) would be many times slower, so **use an SSD.**
- **A laptop** works but set it to **never sleep**, and keep it plugged in with the lid open or the lid action set to **Do nothing**.
- **Network:** a **cable** to the shop's switch, and a **fixed address** (ask the router for a DHCP reservation for this PC, or set a static address) so that the tills always find it, for example `192.168.1.10`.
- **Power:** a **UPS** (section 6).
- **A second drive for backups:** a USB disk, or a PC folder that syncs to the cloud. **A backup on the same disk does not survive that disk dying.**

## 5. Till PC and its equipment

- **The PC:** any ordinary Windows 10/11 PC. It runs the **till program** (a small program that serves the screens, keeps the one sale in progress safe on disk, and keeps a read-only copy of the products) and a browser. **Advice:** 4 GB works, 8 GB is comfortable, an SSD makes the start-up quick.
- **The screen:** the till is laid out for **1366 × 768** and for a **1024 × 768 touch tablet**; buttons are at least 48 pixels tall for fingers. A larger screen is fine.
- **Receipt printer.** The receipt is **plain English letters** (an Arabic product name is printed in transliterated Latin letters; this is on purpose, so any cheap printer works).
  - It **must speak ESC/POS** (almost every thermal receipt printer does; some ship in their own command set and need an "ESC/POS emulation" setting switched on). **Check the model before buying.**
  - **80 mm** paper is 42 characters a line; **58 mm** is 32. Set this in the shop settings.
  - Connection, in order of ease: **USB** (installed in Windows as an ordinary printer, for all users), a **COM port** (a USB-serial cable, or a Bluetooth printer after pairing it in Windows), or **network** (a fixed address on the shop network, port 9100).
  - **Not supported:** Bluetooth Low Energy printers, and printers without ESC/POS.
  - Which printer model to standardise on is still an open owner decision (`docs/QUESTIONS.md`). Buy one, test it on opening day, then buy the rest.
- **Cash drawer:** the usual kind plugs into the **printer's drawer port** and the printer opens it. Buy the drawer with the printer and check the cable fits. Some drawers have their own COM or network connection; that works too.
- **Barcode scanner:** a **USB (or Bluetooth) scanner that acts like a keyboard**, set to add **Enter** after each code. It needs no driver and no setting in the program. Scanners with their own COM or network connection also work. The system accepts any barcode string (EAN-13, EAN-8, shop-made numbers).
- **Advice:** keep a **spare printer and a drawer key** at the shop.

## 6. Power and the network

- **UPS for the branch server PC and the network equipment it depends on (router and switch).** Without it, a power cut stops the shop's tills (they cannot reach the server) and a sudden loss of power is hard on any PC. **Advice (rule of thumb):** a 600 to 1000 VA line-interactive UPS gives a small PC and a router roughly 10 to 20 minutes; check the maker's run-time chart for your total load. The data itself is safe in a power cut (every sale is saved in one step), the UPS is so that the PC can shut down cleanly and the shop can finish the sale in hand.
- **Wired network.** Tills and the branch server on **Ethernet** through one switch. Wi-Fi works but is where "the till suddenly stopped" comes from. If any till must use Wi-Fi, use **HTTPS** between it and the branch server (manual 3, Part 4).
- **Ports.** The branch server listens on **3000** for the shop's tills; the till program listens on **8080** on its own PC only; HQ listens on **4000** behind its proxy (443 from outside). Nothing else is opened. Shops need **no inbound internet port**: they call HQ.
- **The internet link of a shop** can be an ordinary connection: a shop sends HQ a small report every 15 seconds and its sales as they happen, and receives catalog changes. The **first connection** downloads the whole catalog and the product pictures, which can be hundreds of megabytes (**advice**): do the first connection on a good link.

## 7. Disk space: the data and the backups

| What | Rough size | Basis |
|---|---|---|
| The program and its packages, per project | **about 250 MB** | **measured** (packages 166 to 202 MB, plus the program and the build) |
| A shop's database, per year | **about 150 MB** for a busy shop (about 80 sales a day) with 8,000 products | **measured** on a generated shop: 155 MB after 29,400 sales. A real shop's own history (22,700 sales, 1,700 products) was about 13 MB, so this is a safe upper figure |
| HQ's database, per year | **about 150 MB per busy shop**, so about 1.5 GB for ten shops | **advice**: HQ keeps a copy of every shop's records |
| Product pictures | up to 5 MB each | the program's limit; the size you need depends on how many products have a picture |
| **Backups, per place** | **up to 30 times the database** | **measured**: every backup is a full, encrypted copy, and the newest 30 are kept (`BACKUP_KEEP`, default 30) |

**Rule of thumb:** make the backup drive **at least 20 times the size of the database you expect in three years**. A shop database of 450 MB means about 13 GB of backups in each place, so a 128 GB external drive is generous. You can keep fewer copies by setting `BACKUP_KEEP` lower in the settings file.

## 8. Shopping lists (examples)

**One shop, one till (a PC does both jobs).** 1 PC (Branch server specification, SSD, 8 GB) with a 15" touch screen, 1 thermal ESC/POS printer, 1 cash drawer, 1 scanner, 1 UPS (600 to 1000 VA), 1 USB backup drive (128 GB or more). No HQ needed: the shop works alone.

**A chain of three shops with three tills each.**
- HQ: 1 PC or rented Windows server (4 cores, 8 GB, 256 GB SSD), a second disk or drive for backups, a UPS if it is a PC, a domain name.
- Each shop: 1 branch server PC (4 cores, 8 GB, 256 GB SSD), 1 UPS, 1 switch, 1 external backup drive, 3 till PCs (each with a screen), 3 printers, 3 drawers, 3 scanners, cables.
- Spares: 1 printer, 1 drawer key, 1 scanner, 1 till PC for the chain.

## 9. What was and was not measured

**Measured, on a development laptop with an SSD (12th-gen Core i5, 16 GB, Windows 11):** the memory of the programs, the speed ceiling of a branch server (roughly 150 to 270 sales a second) and its cause (the flush on every commit), the database growth of a generated shop, the size of the packages. The load tests are in `docs/09-load-test.md`.

**Not measured:** any real shop PC and disk, a hard disk (HDD), a Wi-Fi till, HQ with ten real branches, the first-connection download with real pictures, a real receipt printer, drawer or scanner. The opening-day checklist covers the equipment; the rest is learned on the first real shop.
