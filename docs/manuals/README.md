# Manuals: installation and daily use

**Manuals 01 to 05 are written for** the person who installs and looks after the machines (a technician; no programming is needed). The owner can read it too: Part 1 of each manual says what you need and why.

These manuals say, step by step, how to put each part of the chain on its own machine. They were written from the install scripts and the program's own settings, and the commands that talk to the servers (creating the first admin, connecting a branch to HQ) were tried against real running servers. **What has not been done yet: the install itself on a real Windows till PC, a real receipt printer and drawer, and HQ behind a real internet name.** Each manual says plainly which of its steps have only been tried on a development PC, and the opening-day checklist is where you prove them on the real equipment.

## Using the system day to day

| Read | For whom | What it covers |
|---|---|---|
| [06 Cashier guide](06-cashier-guide.md) | The person at a till | Opening the register, a sale, paying, holds, accounts, mistakes, what to do when the till stops, closing |
| [07 Shop manager and admin guide](07-manager-guide.md) | A shop's manager and admin | The day, approvals, products and stock, drawers and wallets, returns and deletions, debts, reports, Settings, problems |
| [08 HQ guide](08-hq-owner-guide.md) | The owner and head office | Overview, branches, catalog, exchange rate, customers, buying, backups, staff, HR and payroll |

These three were written from the screens and the design notes and have **not yet been used by staff at a real shop**: the first week of use is their test. Arabic versions are not written yet.

## 1. The system in one picture

```
                         the internet
                              │   (HTTPS; branches call HQ, HQ never calls a branch)
                    ┌─────────┴─────────┐
                    │        HQ         │   one per customer      → manual 2
                    │  catalog, prices, │
                    │  staff, reports   │
                    └─────────┬─────────┘
          ┌───────────────────┴───────────────────┐
┌─────────┴─────────┐                   ┌─────────┴─────────┐
│  Branch server PC │  one per shop     │  Branch server PC │   → manual 3
│  keeps the sales  │                   │  (another shop)   │
└─────────┬─────────┘                   └───────────────────┘
          │  the shop's network cable / switch
 ┌────────┼──────────────┐
┌┴──────┐ ┌┴──────┐ ┌────┴──┐
│ Till  │ │ Till  │ │ Till  │   one PC per till, each with its   → manual 4
│ PC 1  │ │ PC 2  │ │ PC 3  │   own receipt printer, cash drawer
└───────┘ └───────┘ └───────┘   and barcode scanner
```

A **small shop with one till** puts the branch server and the till program on the same PC. A shop that does not belong to a chain does not need HQ at all.

| Machine | What runs on it | Port | Manual |
|---|---|---|---|
| **HQ** (a PC, or a rented Windows server) | the HQ program and its screen | 4000 (behind a TLS proxy: 443 from outside) | [02 HQ](02-hq-installation.md) |
| **Branch server PC** (one per shop) | the branch server: it owns the shop's database | 3000, on the shop network only | [03 Branch server](03-branch-server-installation.md) |
| **Till PC** (one per till) | the till program (its own small server and the screens), the print agent if needed | 8080, on that PC only | [04 Till](04-till-installation.md) |
| **Online shop** (optional; the same machine as HQ is fine) | the online shop program and its storefront, for customers' phones | 4002 (behind the same web server as HQ, at `/shop/`) | [09 Online shop](09-online-shop-installation.md) |

## 2. Which manual, in which order

| Step | Read | Why in this order |
|---|---|---|
| 1 | [01 Machine specifications](01-machine-specifications.md) | Decide and buy what each machine needs before anyone travels |
| 2 | [02 HQ installation](02-hq-installation.md) | A branch joins by asking HQ (HQ's admin accepts) or by a one-time code that HQ makes, and a branch must connect while its catalog is still empty. So HQ comes first |
| 3 | [03 Branch server installation](03-branch-server-installation.md) | One shop at a time. Connect it to HQ **before** anyone adds products at the shop |
| 4 | [04 Till installation](04-till-installation.md) | Each till PC, with its printer, drawer and scanner |
| 5 | [05 Opening-day checklist](05-opening-day-checklist.md) | One sheet to prove the shop is ready, to print and tick |
| 6 (optional) | [09 Online shop installation](09-online-shop-installation.md) | After HQ has a rate and a connected shop: the customers' online shop. Orders are fulfilled by the shop's manager at the till screen, with drivers who report on their phones |

**Not installed at a customer:** the **stress lab** (`stress-lab/`, `docs/20-stress-lab.md`) is a developer tool for testing the chain on one PC. **Built as a first slice only:** the online shop (`marketplace/`, [manual 9](09-online-shop-installation.md)): customers can order, and the shop that serves their area accepts, packs, sends out and records the delivery at its till screen and can use drivers who report on their phones. **Not built yet:** the phone app (`mobile-app/`).

## 3. Conventions used in these manuals

- **"PowerShell as Administrator"** means: Start menu, type `powershell`, right-click **Windows PowerShell**, **Run as administrator**. A normal PowerShell window is written just "PowerShell".
- Commands are in grey boxes and are typed exactly as shown. Words in `<angle brackets>` are for you to replace (for example `<your HQ name>`). The folder names `C:\POS-app`, `C:\POS` and `C:\POS-HQ` are the defaults; keep them unless you have a reason.
- Button and menu names are in **bold**, as they appear on the screen. The screens can be set to English or Arabic; the manuals use the English words.
- **You should see:** lines tell you what a correct step prints, so you know to continue. If you see something else, go to that manual's **When something is wrong** table.
- **Passwords and the backup passphrase.** Each install asks you to choose a backup passphrase (at least 12 characters). **Write it on paper and keep it away from the machine.** Without it no backup can be restored, and nobody can recover it for you. Never put a password in an e-mail, a chat or a ticket.

## 4. Getting the program onto a machine

Each machine gets **one folder** (`till`, `branch-server` or `cloud-hq`), copied without what the machine builds for itself. On a development PC that has the whole project:

```
npm run pack:project -- till D:\transfer
npm run pack:project -- branch-server D:\transfer
npm run pack:project -- cloud-hq D:\transfer
npm run pack:project -- marketplace D:\transfer
```

Each command writes one clean folder (about 1 MB) into `D:\transfer`; copy that folder to the machine with a USB stick or a network share. **Do not copy a project folder with `robocopy /XD` or by hand** unless you leave `node_modules`, `dist` and the test folders out exactly as the packer does: the packer knows that a source folder called `backups` inside `till\web\src\features` must be kept. On the machine you then run `npm install` (and `npm run build` for the till and HQ) inside that folder, which needs the internet once.

## 5. Things to know before you start

- **No stock check ever blocks a sale, and there is no tax.** Selling prices include everything. The shop's exchange rate (LBP per US dollar) is set by the admin and every sale remembers the rate it was made at.
- **A till stops selling when it cannot reach its branch server.** It says so, keeps checking, and carries on by itself when the link is back. This is on purpose (it avoids sales that are later refused). So the branch server PC and the network cable matter more than any single till: put the server PC on a UPS (manual 1).
- **HQ, and the online shop if you install it, are the only machines reachable from the internet.** Branches always call HQ; the online shop calls HQ and nothing else. A shop behind an ordinary router needs no open port.
- **Both chain set-up steps have a screen:** connecting a shop to HQ is **Settings → HQ link** at the shop ([manual 3](03-branch-server-installation.md), Part 5) and the chain's exchange rate is **Exchange rate** at HQ ([manual 2](02-hq-installation.md), Part 6).

## 6. Where the details are

The manuals are the short path. The design and the reasons are in `docs/07-operations.md` (running a shop PC), `docs/17-chain-rollout.md` (rolling out a chain), `docs/19-till-hardware.md` (printer, drawer, scanner), `docs/14-connection-and-till-backend.md` (how a till talks to its branch server) and `docs/08-security-review.md`.
