# 08 · HQ guide for the owner and head-office staff

**Written for:** the owner of the chain and the people who work at head office (catalog, buying, HR, payroll). The HQ screen is a web page: open HQ's address (for example `https://hq.yourchain.com`) in any browser, on a PC or a phone.

**What this guide was written from:** the HQ screen's own pages and `docs/18-hq-screen.md`, `docs/12`, `docs/15`, `docs/16`, `docs/17`, `docs/21`. The pages were tested in a real browser against a test HQ; they have not yet been used by the customer's own staff. The installation is in [manual 2](02-hq-installation.md).

HQ speaks English and Arabic: the button on the sign-in page and in the menu switches (the page turns right to left, amounts keep their digits). **What HQ's server says in a refusal stays in English.**

## 1. What HQ is, and what it is not

- HQ holds the **one catalog** (products, prices, categories, brands, units, suppliers), the **exchange rate**, the **staff and pay**, and receives **what every shop did** (sales, returns, registers, stock, wallets, customers).
- A shop **keeps selling when the internet is down** and catches up by itself afterwards. HQ is a mirror that is a few seconds behind, never "the till".
- HQ **never changes a shop's sale**. A mistake in a shop is corrected at that shop.
- HQ is the **only part reachable from the internet**. Guard its passwords.

## 2. Who can do what at HQ

Each person has their own account. The server enforces it; the screen only hides what you cannot use.

| Role | Can |
|---|---|
| **viewer** | Read the Overview, branches, catalog, rates, customers, purchasing, schedule, attendance, stock suggestions. No buttons to change anything |
| **catalog** | Everything a viewer does, plus change the catalog, set shop prices, **set the exchange rate**, import products, make purchase orders and suggestion drafts |
| **hr** | People, attendance corrections, schedule, leave. **Cannot read pay** |
| **payroll** | Pay setup and payroll runs. **Cannot change people** |
| **admin** | Everything, including Branches, Backups, Staff accounts, paying suppliers |
| **employee** | Only **My pay**: their own paid payslips and two weeks of their own attendance |

A new account is stopped at **Choose your own password** (at least 12 characters) before it sees anything. The owner's first account was made at installation ([manual 2](02-hq-installation.md)); **make accounts for the others on the Staff page and stop using a shared one.**

## 3. Signing in, and every morning

1. Sign in with your name and password. A wrong answer says only "the name or the password is wrong". Repeated failures lock the account for a while.
2. **Overview** is the page to read first. It says **"Everything is fine"** or **"Something needs a look"**, with each problem in plain words:

| Problem shown | Usually means | What to do |
|---|---|---|
| Never connected | A branch was added but its manager has not typed the code yet | Give them the one-time code (Branches → New code) |
| A branch shows **refused: not the server HQ knows** (overview: *HQ does not recognise this branch's server*) | A different server connected for it, or an older backup was restored there. HQ takes nothing from it (it would overwrite the branch's history) | Replace its server (the next section), then have the shop install a fresh one |
| A branch shows **waiting for the new server** or **restoring its history…** | A replacement is under way | Wait: the new server takes the history back from HQ and records nothing until it has finished. Nothing is lost at HQ |
| A number beside Branches in the menu | A shop asked to join and nobody has answered | Open Branches, check the request, **Accept…** or **Decline…** |
| Silent | HQ has not heard from the branch for a while | Phone the shop: server off, internet down, or the program stopped |
| Not pulling | The branch is online but not receiving HQ's changes | Ask the shop to check Settings → HQ link |
| Disagrees with HQ | The daily control found different totals | At the shop: Settings → HQ link → **Send everything again**; HQ never fixes a difference by itself |
| Backup overdue | HQ's own backup did not run | Backups page (Part 9) |

3. Below it: today's sales, net sales, returns and profit for the chain (as the shops have sent them so far, Beirut time), and a row per branch with its state, when it was last heard, today's sales and open tills. **Always look at "last heard"**: a figure from a silent shop is old, and HQ shows its age rather than passing it off as now. The page refreshes each minute.

## 4. Branches: opening a new shop

**Branches** (admin changes; any staff reads).

**Two ways to bring a shop in.** A shop can **ask to join** from its own setup page: a box **Branches asking to join** appears on this page (and a number beside Branches in the menu). Check who it is, press **Accept…**, confirm the code, name and kind, and press **Accept this branch**; the shop connects by itself and may then add its tills. **Decline…** with a reason tells the shop why. Or you can add the branch yourself and give its installer a one-time code:

1. **Add a branch:** its code, its name and its **kind**:
   - **Shop** (sales branch): has tills and sells.
   - **Stock** (warehouse): has **no tills**, only receives goods and ships to shops.
   The kind is chosen now and **cannot be changed once the branch connects**.
2. HQ shows a **one-time code**, once, in a box. Copy it now; it is not shown again (use **New code** if it is lost, for a branch that has not connected).
3. At the shop, the admin types HQ's address and this code into **Settings → HQ link** ([manual 3](03-branch-server-installation.md) Part 5). **Connect the shop while its catalog is still empty**: the catalog then comes down from HQ. A shop with its own products is refused.
4. The shop's state turns online, and its catalog, prices and the exchange rate arrive within moments.
5. **Close** a branch to stop it, **Reopen** to bring it back. Nothing is deleted.

## 5. The catalog

**Catalog** (catalog and admin change). The shops cannot change any of this: at a connected shop the catalog pages say **Managed at HQ**.

- **Products:** search by name or barcode; filter by category, brand, supplier, on sale or retired. **New product** or open one to change: name, barcode, currency, selling price (tax is included in every price; there is no tax to add), cost, category, brand, unit, supplier, **stock alert**, expiry date and the receipt name (English letters only; made from the name if you leave it empty).
  - **Money is read exactly.** A comma is only a thousands separator: `450,000` and `1,500.50` are accepted, `5,5` is refused (it could mean 5.5 or 55, so it is refused rather than guessed).
  - A taken barcode is refused (one active product per barcode in the chain).
  - A product is never deleted: **Retire the product** hides it at every shop and keeps its history; **Put it on sale again** brings it back.
  - **Price at each shop:** each shop sells at the product's price unless you **Set price** for that shop. **Use the product price** removes the exception.
  - A **stock alert** is the number at which the shop is told the product is low; empty means never, 0 means "when none are left".
- **Lists:** categories, brands, units (tick "can be sold in parts" for kilos) and suppliers. Add and rename; nothing is deleted; a name already in use is refused whatever the capital letters.
- **Import:** a spreadsheet (CSV) or pasted text. **Check the file** shows every row (new, changes, nothing to change, or a problem and its reason), the columns ignored and the categories, brands and suppliers that would be created (only if you tick it). **Apply to the whole chain** works only for exactly the file you checked, only if no row has a problem, and after a question. Applying the same file twice changes nothing. A template can be downloaded. In Excel, save barcodes as **text**: `7.6E+12` is refused.

A change reaches every connected shop within moments, and each till refreshes within a few seconds. A shop that is offline gets it when it returns.

## 6. The exchange rate

**Exchange rate** (catalog and admin set).

- **Right now** shows the rate in force (LBP per 1 US dollar) and since when; the list shows earlier rates, each marked **In force** or **Not in force yet**.
- **Set the rate:** type whole lira (spaces or commas are fine; decimals are refused). **Start it later** sets a future time. A rate more than **10% away** from the current one asks "Is that right?".
- Saving adds a row (a rate is never edited) and **every connected shop receives it**. **Sales already made keep the rate they were made at**, so past totals never change.
- A connected shop **cannot set its own rate**; its page says it is set at HQ.
- **Set today's rate every morning** (or whenever it changes).

## 7. Customers and what they owe

**Customers** (read only). One person is one **phone number**, however it is written, across all shops: they appear once, with what they owe at each shop and in total.

- It lists shops that spell the name differently, and any payment taken at one shop for a debt at another that has not yet been placed on a sale.
- Customers **without a phone number** are counted but not listed (HQ cannot tell whether they are someone at another shop).
- Search by name or any spelling of a phone; **only people who owe**; limit 50, 100 or 200.
- HQ never changes a customer. A customer is made and changed at their shop, and a debt is paid at a shop; a payment taken at a different shop is passed to the right sales automatically (oldest first).

## 8. Buying and stock

Goods are bought **by HQ** and **delivered to stock branches only**; a connected shop makes no purchases of its own.

- **Purchasing** (catalog and admin make and place; admin pays):
  1. **New order:** supplier, currency, a note, and lines (found by name or barcode), each going to a stock branch with a quantity and a unit cost (filled from the product's cost). It is saved as a **draft**: nothing is ordered yet. A draft can be changed.
  2. **Place** it: each stock branch is told what to expect, and the lines freeze.
  3. The stock branch **receives** against what was ordered, in parts if needed, never more than is outstanding. The product's cost follows the price paid. The order **closes by itself** when everything has arrived, or you can **close** it to accept what arrived. A draft or a not-yet-delivered order can be **cancelled**.
  4. **Pay the supplier** (admin): an amount in the order's currency; part payments are fine; more than is owed is refused. The page shows **what HQ owes each supplier**.
- **Stock suggestions** only suggest; they never buy or move anything.
  - **What to buy:** stock branches at or under a product's alert, counting what is on the way and on order, suggesting enough to reach **twice the alert**. "Shops could not get" lists what shops asked for in the last 30 days that no stock branch could supply. Choose rows to make **one draft order** to review.
  - **Slow shops:** stock lasts longer than the "slow" number of days: send some back to a stock branch. **Fast shops:** stock lasts less than the "fast" number of days: ask a stock branch for more. Stock never moves shop to shop.
- **Shop requests:** a shop asks for goods; HQ routes the request down an ordered list of stock branches. A stock branch fills it (one command); what it cannot supply goes to the next, and what nobody can supply is closed as **not available**.

## 8b. The online shop

If the chain has an online shop ([manual 9](09-online-shop-installation.md)), **Online shop** in the menu is its page at HQ. Customers open the shop on their phones, choose where to deliver, fill a cart, create an account with a phone number and a password, and order. They pay in cash when the order arrives.

- **The link** says whether the online shop's program is linked to HQ and when HQ last heard it. **Make a link code** (admin) shows a one-time code once, for whoever installs the program; **Unlink the online shop** stops the shop at once.
- **Delivery areas** (catalog and admin): add an area with its name, **the shop that delivers**, the **delivery fee** and the **smallest order**, in whole lira. **Change** it, or **Turn it off** (an area is never deleted). Customers pick one of these areas, so name them the way customers say them. A stock branch (warehouse) cannot deliver.
- **What customers see:** only what the area's shop **has** (its stock minus what open orders already hold back), at **that shop's own price** if you set one under **Catalog → Price at each shop**, else the product's price. Retired products are not shown. **A shop that HQ has not heard from for 10 minutes takes no online orders.**
- **Orders** lists what customers placed, newest first. **Lines** shows what they ordered, where to deliver, and the **total to collect in cash**. HQ works out the price itself (the customer's phone only shows an estimate), adds the delivery fee, and rounds the total like a till does.
- **What happens next, at the shop.** HQ sends each order to the shop that serves the area. Its manager accepts it (after that the customer can no longer cancel), packs what is really there, sends it out and records the delivery or its failure at the shop's till screen **Online orders** ([manual 7](07-manager-guide.md), part 4b). You follow it here: the state is **Placed**, **Accepted by the shop**, **Packed**, **Out for delivery**, **Delivered**, **Delivery failed** or **Cancelled** (by the customer, or by the shop with its reason). **Packed** shows the new total to collect when something was missing. A delivered order is a **cash sale** at that shop, and shows in the chain's sales like any other. **The report.** The **Online shop report** (same page) shows any period: orders placed, delivered, failed and cancelled (by the customer or by the shop), the sales collected, the average order, how long an order takes from placing to delivery, how much of what was ordered was really packed (a shop that is often out of stock shows here), the cash difference at settlement, and a table by shop, by area and by driver. **Protection:** a customer can have at most five orders on their way at once, and a phone with three failed deliveries in 90 days is asked to call the shop. **Drivers.** Under **Delivery drivers** an admin makes an **employee** (made under People, with a sign-in) a driver for one shop (**Make a driver**), and can turn him off or on. The shop's manager names the driver when an order goes out; the order here then shows his name, the run, what he reported and the cash the shop counted (with any shortage). **The driver's phone:** he signs in at HQ with his own employee account and sees **My deliveries** at the top of his page: where to go (with a call link and a maps link), what to collect, and for each order one report, **Delivered, cash collected** or **Could not deliver** with a reason. His report moves no stock and no money: the shop counts the cash and settles it. **A phone with three failed deliveries in 90 days** is asked to call the shop instead of ordering. **Not built yet:** a driver's live location, route planning, paying drivers per delivery, substituting a product, messages to the customer.

## 9. Backups

**Backups** (admin). HQ makes its own encrypted backup every night and keeps the last ones.

- The page shows when the last backup was made, whether it worked, encrypted or not, whether a **second copy** exists, and the files on disk. **Back up now** makes one on demand.
- **Copy a backup off the machine regularly** (a second copy elsewhere): a backup on the same disk does not survive the disk.
- The **backup passphrase** (chosen at installation) is on paper, away from the machine. Without it a backup is useless.
- A restore is done with HQ stopped ([manual 2](02-hq-installation.md)); a shop's backup can never be restored over HQ.

## 10. Staff accounts

**Staff** (admin): add a person with a temporary password and a role (viewer, catalog, hr, payroll, admin), change a role, set a new temporary password, close or reopen an account. You cannot change your own role or close yourself. Every change is recorded with who made it.

## 11. People, attendance and schedule (HR)

- **People** (hr and admin change): everyone who works in the chain and where they work. **Add a person:** a code, a name and the branches they work at. Set the **attendance PIN** (4 to 8 digits; typed once in a box and never shown again; it can only clock in and out). Give an employee a **sign-in** if they should read their own payslips (a name and a temporary password). A cleaner or a bagger can have **no sign-in**. Mark who has **left**. Employee codes are never reused.
- **Attendance:** the days of a period, by branch or person: each clock-in and clock-out, the hours worked, and a red flag where a punch is missing (in twice, out without in, still in). HR **adds a missed punch** or **cancels** one, always with a reason that is kept. **A punch a shop recorded is never edited.** A night shift counts to the day it began.
- **Schedule** (four tabs):
  - **Roster:** a week for one branch, a row per person, a day per column; each cell a shift or "off", saved as soon as it is chosen. **Copy last week**. Holidays are marked.
  - **Plan and what happened:** each rostered day as worked, absent, on leave, a holiday or not on the roster, with late and left-early minutes. A day not yet over is "still to come", never an absence.
  - **Leave:** requests (approve, reject, cancel), a form to record one, and the kinds of leave (paid or unpaid).
  - **Shifts and holidays:** shifts with their hours (type `hh:mm`; a night shift shows "(next day)"). Shifts are retired rather than deleted, so old rosters keep their meaning.

## 12. Pay (payroll and admin only)

**Pay is the most private data in the system.** It is stored only at HQ, never sent to a shop, and never put in a log. Only payroll, admin and the person it is for can read it.

1. **Pay setup:** how each person is paid (**monthly**, **daily** or **hourly**, in **LBP or USD**, overtime, the rules that apply), the dated **rules** (NSSF and income tax: a percent with an optional cap, or brackets) and **loans and advances**. **Nothing is edited:** a change is a new row from a given day, and older rows stay visible. The accountant must **confirm the NSSF and tax rules**: the system never has a rate built in.
2. **Payroll** (a run for one period): start a run, **Calculate**, check the warnings and each payslip (**Lines** shows every line), add **extra lines** (a bonus or a deduction for one person), then **Approve**, **Pay** and **Lock**. Each step asks "are you sure". **After approval the figures are frozen.** A mistake found later is a manual line in the **next** run.
3. **HQ refuses to calculate** until every connected shop involved has sent its attendance up to the end of the period (it says which shop is behind), and until the period has finished and an exchange rate exists.
4. **Print** a payslip: it opens through a one-use link that expires in minutes, in English or Arabic like the screen. Every view and print is recorded without an amount.
5. **First run:** compare the system's figures with the accountant's own calculation for the same period **before anyone is paid from it**.

**My pay** (an employee's account): their own **paid** payslips and two weeks of attendance. Nothing else is reachable.

## 13. If something is wrong

| You see | Do this |
|---|---|
| A branch silent on Overview | Phone the shop. Their till still sells; it will catch up when the link returns. Nothing is lost |
| "Disagrees with HQ" | At the shop: **Settings → HQ link → Compare with HQ**, then **Send everything again** |
| A new price does not reach a till | Check the shop's HQ link state; a shop that is offline gets it on return |
| An import is blocked | Fix the rows named; barcodes must be text; the file must be checked again after any change |
| Payroll will not calculate | Read the message: a shop behind on attendance, a period not finished, or no rate |
| You cannot sign in | Wrong name or password, or the account is locked for a while. An admin can set a new temporary password (Staff) |
| The screen looks old after an update | Reload the page. If a new screen is missing, ask the person who installed HQ to restart it |

## 14. Good habits

- Read **Overview** every morning. Set the **exchange rate** each day it changes.
- Give every person their own account with the smallest role they need.
- Keep a backup copy off the machine and the passphrase on paper.
- Do not edit history: corrections are new rows with a reason, everywhere in the system.

## When a shop's server PC is lost

The shop's sales, stock, customers and registers are at HQ, up to the last thing the shop sent. To put them on a new PC:

1. **Branches** → the row of that shop → **Replace server…** and confirm. The old server stops at once, and a **replacement code** is shown **once**: copy it now.
2. The shop installs a **fresh** server on the new PC ([manual 3](03-branch-server-installation.md), the first-run page) and types the code at **Settings → HQ link → I have a one-time code from HQ**. It must be a fresh install: a server that has been used is refused, and says so.
3. The shop's state here says **restoring its history…**, then **connected** once everything has been put back and checked against HQ's copy. The new server records nothing until then.
4. **What does not come back:** the shop's accounts (names and passwords), its tills, its settings and its own audit log are not held at HQ. The shop adds them again. Old records show their maker as "Former user N" (or as the shop's first admin, if the numbers meet).

Do not restore an old backup file over a connected shop and carry on: HQ will refuse that server, by design, and you will see **refused: not the server HQ knows**.
