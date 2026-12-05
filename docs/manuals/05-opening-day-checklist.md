# 05 · Opening-day checklist

**Written for:** the installer and the shop's owner or manager, standing together at the shop on the day before it opens (or the morning of the first day). **Print this page** and tick each line. It proves, on the real equipment, the things this system has only been tested on without: a real PC, a real printer and drawer, a real network. **If a line fails, do not open the shop like that**: the last column says where to look.

Shop: ________________  Date: ____________  Installer: ________________  Owner / manager: ________________

## A · HQ (skip for a shop without HQ)

| ☐ | Check | If it fails |
|---|---|---|
| ☐ | `Get-ScheduledTask 'Chain HQ'` says `Running`, and `https://<HQ name>` shows the sign-in page **with a padlock** from another computer | [02](02-hq-installation.md) Parts 3 and 4 |
| ☐ | The owner signs in, and each HQ person has their **own** account (Staff page). No shared password | [02](02-hq-installation.md) Part 5 |
| ☐ | `HQ_ADMIN_TOKEN` is **not** in `C:\POS-HQ\service.env` | [02](02-hq-installation.md) Appendix |
| ☐ | **Today's exchange rate** is set at HQ (**Exchange rate** page, manual 2, Part 6) | [02](02-hq-installation.md) Part 6 |
| ☐ | The products are loaded (Catalog → Import, checked and applied) and a few were spot-checked: name, barcode, price, currency | [02](02-hq-installation.md) Part 6 |
| ☐ | This shop exists under **Branches** with the right kind (shop or stock) | [02](02-hq-installation.md) Part 6 |
| ☐ | HQ **Backups** page: a backup was made today ("Back up now"), it is **encrypted**, and **copied to a second place** | [02](02-hq-installation.md) Part 7 |
| ☐ | **The HQ restore drill was done** on another machine and HQ was seen to open from the copy | [02](02-hq-installation.md) Part 7 |
| ☐ | The backup **passphrase is written on paper and kept away from the machine**; the owner knows where | [02](02-hq-installation.md) Part 3 |
| ☐ | **Messages reach the owner:** `ALERT_WEBHOOK_URL` is set in `service.env` (Slack, Discord, Mattermost or ntfy). Stop a connected shop's server for 15 minutes: the owner's phone gets "has not been heard from", and "Over" when it is started again. Without this, nobody is told when a shop goes quiet | [02](02-hq-installation.md) Appendix, [17](../17-chain-rollout.md) §5a |
| ☐ | **The managers and admins of the shops** are made at HQ under **Branch accounts** (name, role, the shops each works at). Each chose their own password at their first sign-in at the shop | [02](02-hq-installation.md) Part 5 |

## B · The shop's server PC

| ☐ | Check | If it fails |
|---|---|---|
| ☐ | The PC is on a **UPS**, connected by **cable**, set to **never sleep**, time zone **Beirut**, time set automatically | [01](01-machine-specifications.md), [03](03-branch-server-installation.md) Part 2 |
| ☐ | It has a **fixed address**: _______________ (reserved in the router or set on the PC) | [03](03-branch-server-installation.md) Part 2 |
| ☐ | `Get-ScheduledTask 'Darwish POS'` says `Running`; the healthz command prints `200` | [03](03-branch-server-installation.md) Part 3 |
| ☐ | **Restart the PC.** The server is running again by itself, with nobody signed in | [03](03-branch-server-installation.md) Part 11 |
| ☐ | From a till PC, `Test-NetConnection <address> -Port 3000` says `True` | [03](03-branch-server-installation.md) Part 4 |
| ☐ | **Connected to HQ** (Settings → **HQ link** says **online**, and **Compare with HQ** says both hold the same); HQ shows the shop as **connected** and the shop's **products and exchange rate** appear on the till | [03](03-branch-server-installation.md) Part 5 |
| ☐ | `npm run preflight -- --env C:\POS\service.env` has **no FAIL** | [03](03-branch-server-installation.md) Part 8 |
| ☐ | Settings → Backups: a backup was made today, **encrypted**, with a **second copy** on the other drive | [03](03-branch-server-installation.md) Part 7 |
| ☐ | **The restore drill was done** for this shop on another PC | [03](03-branch-server-installation.md) Part 7 |
| ☐ | The backup **passphrase is on paper**, away from the PC | [03](03-branch-server-installation.md) Part 3 |

## C · People

| ☐ | Check | If it fails |
|---|---|---|
| ☐ | The shop's **admin** has a long password that only the admin knows | [03](03-branch-server-installation.md) Part 5 |
| ☐ | Each **cashier** has an account (Settings → Users); each chose their own password at first sign-in; each has a PIN if wanted. In a chain, the **managers and admins** come from HQ (they appear in Users as "Managed at HQ"); a shop with no HQ makes them here too. **Managers and admins use a password, never a PIN** | [03](03-branch-server-installation.md) Part 6 |
| ☐ | A manager made at HQ **signs in at this shop's till**, also with the shop's connection to HQ unplugged | [03](03-branch-server-installation.md) Part 6 |
| ☐ | The shop's name, the receipt header and the **receipt width** (42 for 80 mm, 32 for 58 mm) are right (Settings → Shop and receipts; the first-run page asked for them, and a new server starts with another shop's name, so **read a test receipt**) | [03](03-branch-server-installation.md) Part 6 |

## D · Each till (one block per till; copy this block)

Till name: ________________  PC: ________________

| ☐ | Check | If it fails |
|---|---|---|
| ☐ | `Get-ScheduledTask 'Darwish POS till'` says `Running`; `http://localhost:8080` opens the sign-in screen | [04](04-till-installation.md) Part 3 |
| ☐ | Settings → Tills lists this till as **Set up**, and the till shows **its own name** | [04](04-till-installation.md) Part 4 |
| ☐ | A cashier signs in, the products are there and the exchange-rate chip shows today's rate | [04](04-till-installation.md) Part 4 |
| ☐ | **Hardware page:** Test print gives a slip **with a cut**; Test drawer **opens the drawer**; Test scan reads a product | [04](04-till-installation.md) Part 5 |
| ☐ | `npm run check-hardware -- --data-dir C:\POS\till` has **no FAIL** | [04](04-till-installation.md) Part 5 |
| ☐ | Print agent (if used): Settings → Tills says `Print agent: online` | [04](04-till-installation.md) Part 5 |
| ☐ | **The register is opened** with the counted opening cash in each currency | the till's own screen |
| ☐ | **A real sale for cash:** the receipt prints, the **drawer opens on the first print**, a **reprint says DUPLICATE** and does not open it | [04](04-till-installation.md) Part 5 |
| ☐ | A scanned product goes into the cart | [04](04-till-installation.md) Part 5 |
| ☐ | **Printer cable pulled:** the sale still goes through, and **Retry** or **Print in browser** is offered; replugged, **Retry** prints | [04](04-till-installation.md) Part 5 |
| ☐ | **Network cable pulled for a minute:** the till says it cannot reach the server and **stops taking sales**; replugged, it carries on by itself | [04](04-till-installation.md) Part 5 |
| ☐ | **Restart the PC:** the till program, the print agent and the full-screen till all come back with nobody doing anything but signing in to the till | [04](04-till-installation.md) Parts 5 and 6 |
| ☐ | The sale made above can be **returned or the register closed** (Menu → Close register) with the counted cash, and the figures agree | the till's own screen |
| ☐ | A **spare printer** and a **drawer key** are at the till | [01](01-machine-specifications.md) |

## E · HQ sees the shop (skip for a shop without HQ)

| ☐ | Check | If it fails |
|---|---|---|
| ☐ | Within a minute of the test sale, HQ → **Branch activity** shows this shop with its tills answering and today's sales | [02](02-hq-installation.md) Part 10 |
| ☐ | HQ → **Overview** shows **no problem** for this shop (not silent, not behind, no backup problem) | [02](02-hq-installation.md) Part 10 |
| ☐ | **Unplug the shop's internet for five minutes**, make a sale, plug it back: the sale reaches HQ by itself, and the shop never stopped selling | [03](03-branch-server-installation.md) Part 11 |

## F · Hand-over

| ☐ | Item |
|---|---|
| ☐ | The owner has: the HQ address and the owner's account; the shop admin's account; **the backup passphrases (on paper)**; the folder `C:\POS-app` kept as a copy of what was installed |
| ☐ | The owner knows the **three daily jobs**: set the exchange rate when it moves (at HQ in a chain); look at HQ **Overview** each morning; see that the **Backups** page says today |
| ☐ | The owner knows who to call, and that **if the server PC is off, no till in that shop can sell** |
| ☐ | The signed-off copy of this page is kept with the installation record |

**Result:** ☐ ready to open   ☐ not ready (list what is open): ____________________________________________

Signed (installer): ________________   Signed (owner / manager): ________________
