# 07 · Shop manager and admin guide

**Written for:** the manager of one shop, and the shop's admin (often the same person). It assumes you have read the [cashier guide](06-cashier-guide.md). The installation is in manuals 02 to 05 and is not repeated here.

**What this guide was written from:** the till's screens, `docs/03-user-stories.md` and the design notes (`docs/13`, `docs/15`, `docs/21`). It has not yet been used on a real shop floor; tell the owner what is wrong or missing.

## 1. Roles: who can do what

| Role | Menu they see | Typical person |
|---|---|---|
| **Cashier** | Till section only | Sits at a till. A **PIN** is for cashiers only |
| **Manager** | Till, Shop (dashboard, products, purchases, transfers, stocktake) and Money (reports, expenses, services, cash, wallets) | Runs the shop |
| **Admin** | Everything, plus **Settings** (shop, exchange rate, users, tills, hardware, backups, HQ link) | Owner or the trusted manager |

A manager and an admin always sign in with a **password**, never a PIN. When a cashier needs a manager's approval (a big discount, a price change, a return, cancelling a sale), the manager types **their own name and password** at the till. The approval works once, for that one thing, for ten minutes, and it is written in the audit log.

## 2. Every day

### Morning
1. Check the **Dashboard**: today's sales, number of sales, profit, average basket, and the count of low-stock products.
2. **Tills activity** (Shop menu): each till is **Online**, **Away**, **Offline** or **Not set up**. Open one to watch it live: who is at it, its sales, its register. "Needing a look" lists a till that is offline with money in its drawer, a register open for more than 14 hours (a forgotten shift), or a printer failing.
3. At a shop of a chain, check that the exchange rate on **Settings → Exchange rate** says it is set at HQ and is today's rate.
4. **Wallets** (Money menu): count each wallet (see Part 5).

### During the day
- Approve what cashiers ask for, by typing your name and password at their till.
- Watch **Tills activity** and **Low stock**.
- Record **Expenses** and cash taken out of a drawer (Part 5).

### Evening
1. Each cashier closes their register (**Close register**). The report shows expected, counted and the difference for LBP and USD. A small difference is normal; a big or repeating one is a reason to ask.
2. Count the wallets again and record the count.
3. Look at **Reports** for the day.
4. Make sure the last **Backup** is recent (Settings → Backups). The backup runs by itself at night; check that it says it worked.

## 3. Products and prices

**Where:** Shop → Products.

- At a **shop that belongs to a chain**, the catalog is owned by HQ: the pages say **Managed at HQ** and offer no buttons to change products, categories, brands, units, suppliers or prices. Ask the HQ staff. (A branch's own price for a product is also set at HQ.)
- At a **stand-alone shop** you add and change products yourself:
  - A product has a name, **barcode**, selling price and cost in **its own currency (LBP or USD)**, category, brand, unit, supplier, picture, an optional **expiry date** and a **receipt name**. The receipt name is English letters only; the system makes it from the Arabic name, and you may correct it by hand.
  - **Low stock threshold:** the number at which you want to be told. Tick **No alert for this product** to switch it off. **0 is a real threshold** (alert when none are left).
  - **Import** a spreadsheet (CSV): the file is checked first and shown row by row. A file with any problem imports **nothing**. An empty cell never overwrites an existing value. Barcodes must be saved as text in the spreadsheet: Excel turns long numbers into `7.6E+12`, and those are refused.
  - **Lists:** categories, brands, units (a unit can be marked "can be sold in parts", which is how kilos work), suppliers.
- **Duplicate barcodes** (old shops with imported data): lists every code shared by several products. For each, **re-code** a product or **merge** the others into the one that stays (their stock moves across; history is never rewritten). When the list is clean, switch the rule on: the system then refuses a second active product with the same barcode.
- A product is never deleted: it is **retired** (hidden), and its history stays.

## 4. Stock

**Stock never blocks a sale or a purchase.** Its only purpose is to tell you when something is low. The quantity may be zero or negative.

- **Low stock** (menu): products at or under their threshold, most urgent first. There is also a list of products near their expiry date.
- **Purchases** (stand-alone shop): record what arrives from a supplier, in part or in full. Receiving the same delivery twice does not add stock twice. It can update the product's cost. **At a shop that belongs to a chain, HQ makes the purchases:** a *stock branch* (a warehouse) receives against what HQ ordered, and a *sale* branch does not buy by itself.
- **Stocktake** (optional, never required): scan or search products to count them (a scan adds one) or type the quantity. Finishing the count books **only the differences**, with a note. The system remembers what it held at the moment you counted, so sales made during the count are not undone. Products you did not count are untouched. A finished count cannot be changed; **Delete** only removes it from the list and does not undo its stock changes.
- **Transfers** (chain only): stock moves between branches only through a shipment and a receipt, never shop to shop by hand. A shop **requests** goods; a stock branch **picks** and ships what it has; the shop receives under **Deliveries** and counts what really arrived. A different count is booked as an adjustment with its reason. A manager ships and receives.

## 4b. Online orders (shops that belong to a chain with an online shop)

If the chain has an online shop ([manual 9](09-online-shop-installation.md)) and HQ has given your shop a delivery area, customers' orders appear in **Online orders** (Shop menu, managers and admins). A banner says how many **new** orders are waiting, the menu item shows the number, and the browser tab's title starts with it (for example `(3)`), so you see it even when you are in another window. The page keeps itself up to date.

**Work an order, step by step** (press **Open the order**; the buttons follow the order's state):

1. **Accept the order.** Your shop asks HQ, so it needs the internet at that moment (if HQ cannot be reached it says so: try again). If the customer cancelled a moment ago, you are told and the order is closed. Once you accept, the customer can no longer cancel it.
2. **Pack it.** Take the goods from the shelf. For each product the box shows what was ordered; **type what you really packed**. A product you do not have is **0** and the customer is not charged for it. You cannot pack more than was ordered, and a product sold by the piece must be a whole number. Then **Packed: ready to go**. The customer's price stays the price they were shown; the new **To collect in cash** total is worked out for you (what is packed plus the delivery fee, rounded like a till) and the customer sees it too. If you cannot supply anything at all, **Turn it down** instead.
3. **Send it out.** Choose the **driver** (the drivers HQ gave your shop; leave it on *No driver named* if you deliver it yourself) and press **Send it out**. To send several packed orders with the same driver at once, **tick them** in the list and press **Send them out together**: they become one **run**. The goods **leave the shelf** now (your stock goes down when the order goes out, not when it is paid). If any order in a run is not packed, none of them leaves.
4. **The driver reports.** The driver tells HQ on his phone that he delivered (and the cash he collected) or could not deliver. You see it in the order: *The driver reports: delivered, 70,000 collected. Count the cash, then record it.* **A driver's report changes nothing in your books by itself.**
5. **Count the cash and record it.** When the driver hands the cash over, **count it**, type the amount in **Cash you counted** (leave it empty if it is exactly what is due) and press **Delivered: … received**, **at a till whose register is open**: the cash becomes a **sale** in that register (the amount that was due, paid in cash, never on account, the delivery fee as a line of its own) and your stock is not reduced a second time. **If you counted less than was due, the shortage is written down** with the order and the run (and shows at HQ); the till's own count at closing will show the same shortage. If the register is not open the screen says so and nothing is recorded.
6. **Delivery failed** instead, with a reason (nobody home, refused): the goods go **back on the shelf** and no sale is made.

**Turn it down** (with a reason) is possible until the order goes out. HQ tells the customer it was cancelled by the shop.

Good to know: orders are cash on delivery only. There is no substitution of one product for another yet (pack what you have; leave the rest at 0). The **Runs** tab shows each run: the driver, every order's state and what the driver reported, the cash **due**, the cash **counted** and the difference, and whether the run is **Settled**. Drivers are made by HQ (an admin, on the Online shop page); ask HQ if one is missing. Every step is in the audit log with your name.

## 5. Money: the drawer, wallets, expenses, services

**Cash belongs to each till; Whish and OMT belong to the branch.**

- **Cash in and out** (Money menu): record cash taken out of or put into a drawer, with a reason. You can also **transfer** between buckets, for example cash to an OMT float; a transfer touching a wallet is written on the wallet's side too.
- **Wallets** (Money menu): one balance per wallet and currency for the whole branch, built from every till's sales, refunds and your movements.
  - **Count the wallets:** open each wallet's own account (the Whish or OMT app), and type the balance it shows now (type 0 if it is empty). The first count is the starting point. Each later count records what it **should be**, what you **counted** and the **difference**. A count is never required and never blocks selling.
  - **Record a movement:** money that moved with no till involved (a top-up, a fee). A reason is required.
  - **History** and **Ledger** show every count and every entry. Nothing is edited: a mistake is corrected by a new line.
- **Expenses:** record shop costs (type, amount, currency, note). They are never edited afterwards.
- **Services:** record what the shop earns from a service (IT support, a repair): what it cost, what the customer paid (the profit is the difference) and where the money went (the drawer or a wallet), so the closing count still agrees.

## 6. Sales, cancellations, returns, deletions

- **Sales** lists the last 7 days (you see everyone's; a cashier sees only theirs). Open a receipt to print it again (**Print again**: marked DUPLICATE, never opens the drawer).
- **Cancel this sale:** only while the register that took it is open; a reason is required. Stock, the drawer and the customer's debt are all put back with new rows; the sale stays on record as cancelled. Once the register is counted, use a **return**.
- **Return items:** find the receipt, choose the items (never more than were sold), confirm. The refund is paid in cash and recorded on the day it is taken back. A cashier needs your name and password.
- **Delete for good…** (a cancelled sale, or a sale that had items returned): a reason, and the word DELETE typed. It takes back everything the sale did (stock, the register's figures even if already counted, the customer's balance) in one step, and the audit log keeps a note of what it was and who deleted it. It is refused if the customer has paid part of it from their account. This cannot be undone: do it rarely.

## 7. Customers and debts

- **Customer accounts:** every customer with **Sales**, **Edit**, **Delete** and **New customer**. Delete hides the customer and keeps their sales; a customer who still owes cannot be deleted. **Walk-In** cannot be deleted or owe money.
- **Debts:** who owes what, with the oldest unpaid date and the open sales, and a CSV export. Payments are received here and applied to the oldest unpaid sale first. There is **no credit limit**: the shop decides whom to trust.
- In a chain, a customer is one person across shops, found by their **phone number** (any spelling), and a debt at one shop may be paid at another.

## 8. Reports

**Reports** (Money menu): sales by hour, day, category and cashier with a date range and CSV export; top and slow products and the margin per product (using the cost at the time of the sale, not today's cost); what suppliers are owed.

- A sale counts on the day it was made; a return counts on the day it was taken back, and is charged to the cashier who made the original sale; cancelled sales are left out.
- The **Dashboard** shows today live.

## 9. Admin: Settings

| Page | What you do |
|---|---|
| **Appearance**, **Language** | Each person chooses the size of letters, light or dark, English or Arabic for themselves |
| **Shop and receipts** | Shop name, receipt footer and width, the **cashier discount limit** (the percent a cashier may give alone), rounding of the LBP total, whether cashiers count the drawer **blind** (default yes), and a **test slip** that prints and can open the drawer |
| **Exchange rate** | LBP per US dollar. A new rate applies to **new** sales only; old sales keep theirs. A change of more than 10% asks "Is that right?". **At a branch connected to HQ this page offers no form: HQ sets it** |
| **Users** | Add a person with a role and a first password (they must choose their own at first sign-in). Give a cashier a **PIN** for switching. **Edit** changes a person; **Delete** asks first. **Every person needs an account here** before they can sign in |
| **Tills** | **Add a till**: type its name and a **one-time code** is shown (works once, for a few minutes, never shown again). On the computer that will be this till, sign in as admin, open Settings → Tills and type the code. **Switch off**, **Switch on**, **New code** and **Disconnect** are there too. Each till has its own register and drawer |
| **Branch server** | The address of the branch server this till talks to, with **Test connection** |
| **HQ link** | Ask HQ to let this shop join the chain (**Join the chain**: HQ's address and the shop's name; HQ's owner accepts and the shop connects by itself), or connect with HQ's address and the one-time code HQ shows when its owner adds the branch. **Until HQ accepts, tills cannot be added.** See [manual 3](03-branch-server-installation.md) Part 5. A shop must connect **while its catalog is still empty**. **Compare with HQ** checks that HQ holds exactly what this branch holds; **Send everything again** resends; **Disconnect from HQ** asks first |
| **Hardware** | This computer's receipt printer, cash drawer and any non-keyboard barcode scanner. Nothing set means the old behaviour: the branch server prints. [Manual 4](04-till-installation.md) and `docs/19` |
| **Backups** | When the last backup was made and whether it worked, **Back up now**, delete an old file, and **Restore**. A restore is applied when the server next starts: it makes a safety copy first. Keep the **backup passphrase** on paper away from the PC |

## 10. When something is wrong

| Problem | What to do |
|---|---|
| A till shows the cannot-reach-server banner | The tills stop selling on purpose while the branch server is away. Check the network cable and the switch, then that the server PC is on and its program is running. Selling resumes by itself |
| Every till is offline | The server PC or the network. Check the UPS and the switch first |
| A sale is "not confirmed" and is refused | **Try again** after fixing the cause, or **discard** it with a reason (a note is kept). Never ring it up again by hand without checking that it is not already in **Sales** |
| A drawer difference | Look at the till's **Tills activity** feed for that shift (sales, returns, cash in/out, expenses). The Z-report shows the figures per currency |
| A till says "Not a till" | The computer has no device token. Settings → Tills → add a till, then enter the code on that computer |
| The receipt does not print | The sale is safe. Check the printer, the **Hardware** page and, if a print agent is used, that it is running (**Print agent: online**) |
| A forgotten clock-in | Ask HR at HQ: a punch is added with a reason; it is never edited |
| Someone forgot their password | Admin: Settings → Users → set a new temporary password |
| A shop connected to HQ cannot change a product, category or rate | That is by design: HQ owns them |
| The wallet count differs | Open the wallet's **Ledger** for the period and compare with the wallet app |

## 11. Good habits

- Count the drawer and the wallets every shift; the shop's figures are only as good as the counts.
- Keep the **audit trail** honest: give a real reason when you cancel, delete or discard.
- Do not share passwords. Use a cashier's PIN only for switching at a till already signed in.
- Keep the server PC on a UPS, and keep the backup passphrase safe.
