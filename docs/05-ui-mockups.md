# 05 · UI Mockups

A clickable static prototype of the checkout screen is in [mockups/checkout.html](mockups/checkout.html). Open it in a browser.
The wireframes below define layout and behaviour. Target: 1366×768 touch/keyboard till, responsive down to a 10" tablet and a phone for the manager views.

**Design rules:** large hit targets (≥ 48 px), high contrast, no modal for the happy path, every action reachable from the keyboard, RTL-ready (Arabic product names exist in the data), LBP shown as the primary currency with the USD equivalent.

## 0. The interface as built (visual refresh, 2026-10-22)

The mockups below were the starting point. This section says what the interface is now; where they differ, this section wins.

**The header** (every signed-in screen). Left: a **Menu** button (hamburger icon only, no text), the shop name, the register and cashier chip and the backup-overdue warning. Right, in this order: **Holds**, the **low-stock** indicator, the connection group (sales waiting to be sent, sales that need attention, and the **Online / Offline** indicator), a **gear** (everyone: a link to the Settings page) and the **account button** (a compact one: initials, name and a dropdown with who you are and your role, Change my password, Switch cashier, Sign out). The exchange rate is not shown in the header any more: the admin changes it under Settings, and it is on every receipt and in the payment dialog. Settings no longer sit in the main menu.

**Language.** Screens can be English or Arabic. A switch in the header, right before the settings button, shows **EN | ع** and is on for Arabic (it is also in the corner of the sign-in page); Settings → **Language** has the same choice as two cards. The choice is kept in this browser (`localStorage`, `pos.lang`) and applied before the first screen is drawn, with `<html lang dir>` set, so Arabic reads right to left: the menu opens from the right, columns and buttons mirror (the CSS uses logical properties and `text-align: start/end`), and arrows that point the way you read are flipped. Digits stay Western, receipts stay in English letters. How it works: a screen calls `const t = useT()` and writes `t('Checkout')` or `t('Register #{n}', { n })`; the English text is the key and `lib/ar.ts` holds the Arabic. A text with no entry is shown in English, so a screen can be translated at a time. `till/web/tests/i18n.test.ts` fails if a text passed to `t()` has no Arabic, if the `{markers}` differ, or if an Arabic entry is left unused. Translated so far: header, menu, sign-in, Settings (menu, Appearance, Language), checkout, cart, payment, held carts, customer choice, opening the register.

**The browser tab** is named after the shop (Settings → Shop and receipts → Name), and follows when it is changed. The name is remembered on this computer (`localStorage`, `pos.shopName`) so the sign-in page and a reload show it before the server has answered; a computer that has never signed in shows "Till".

**Backups.** Each backup file has **Restore** and **Delete**. Delete asks first, says the file cannot be brought back, whether a second copy exists, and warns when it is the newest or the only backup.

**Customer accounts and Debts** are two pages. **Customer accounts** (`/customers`) lists every customer, whether or not they owe: name, phone, address, email and what they owe, with a search box, **New customer**, and on each row **Sales**, **Edit** and **Delete** (edit and delete only for a manager or admin; a cashier can add a customer and browse their sales). Delete asks first, hides the customer and keeps their past sales; someone who still owes cannot be deleted. **Debts** (`/debts`) lists only the customers who owe, with **Sales** and **Receive payment**. The buttons at the end of a row sit on one line, with the same height and gap (`.row-actions`). **Sales** opens a window with the sales behind the debt: by default the sales not fully paid, oldest first (the order a payment is applied in), each with its total, what was paid and what is still owed, and a total that equals the customer's balance; the **Show** box switches to all of their sales (newest first, with a status). **Items** under a row shows what was bought. It reads `GET /customers/{id}/open-sales`, `GET /customers/{id}/sales` and `GET /sales/{id}`, which any signed-in user may call, so a cashier sees the whole debt, not only the sales they made themselves.

**Deleting a sale for good.** On a receipt (Sales → Open), a sale that is cancelled, or that has had items taken back, has a **Delete for good…** button (an ordinary sale does not: cancel it or take items back first). The window says what will change, asks **Why?** and wants the word **DELETE** typed. For a cashier it then asks for a manager's name and password (the same approval used to cancel a sale, for this one sale); a manager or admin is not asked. The sale disappears from the list and from every report, the stock goes back, and the register's figures are recomputed; the audit log keeps a note.

**The Settings page** (`/settings`, from the gear). A side menu on the left (a row of links on a phone) and the chosen section on the right. **Appearance** is for everyone: colours (like this computer / light / dark) and the size of the letters (small, normal, large, extra large) with a preview and "Back to the usual look". The choice is saved in this browser (`localStorage`, `pos.appearance`) and applied before the first screen is drawn, so nothing flashes. **Shop and receipts, Exchange rate, Users, Tills, Branch server, HQ link, Hardware, Backups** are admin only (Tills enrols each till of the branch; Branch server is the address of the branch server a till PC talks to; HQ link connects the branch to HQ; Hardware sets this PC's printer, drawer and scanner; docs/14, docs/19, docs/12). At a branch connected to HQ, the pages whose data HQ owns (the lists, products, rate) say "Managed at HQ" instead of offering buttons. **Backups** shows when the last backup was made and how big it is, a **Back up now** button, and the list of backup files with a **Restore** button on each. Restore opens a confirmation (what will be lost, a tick box "I understand"); after it the page says "Restoring…", waits for the server to come back and reloads (others are sent to Appearance). The old addresses `/rate`, `/users`, `/backups` still lead to the new ones. To add a section, add it to `SETTINGS_NAV` in `lib/nav.ts` and a route under `/settings` in `App.tsx`; colours come from the tokens in `styles.css` and sizes are in rem, so both follow the choice.

**The menu** is a panel that slides in from the left, on every screen size (a native `<dialog>`, so focus stays inside and Escape closes it). It is grouped Till / Shop / Money, every place has an icon, the current page is highlighted, and a person sees only what their role allows (`till/web/src/lib/nav.ts`, tested in `till/web/tests/nav.test.ts`). Cashier: Checkout, Sales, Returns, Customer accounts, Debts, Low stock, Attendance, Close register. Manager adds Dashboard, Tills activity, Products, Lists, Duplicate barcodes, Purchases, Transfers, Online orders, Stocktake, Reports, Expenses, Services, Cash in and out, Wallets. (Purchases are HQ's at a connected branch; Transfers and Online orders are for a branch that is connected to HQ.)

**Look:** warm paper background, white cards with soft corners, teal for the one main action on a screen, IBM Plex Sans (with Arabic) served by the app itself, tabular figures for money, tokens for colour, spacing (4, 8, 12, 16, 24, 32 px), small corner radii (6 px for buttons, fields and chips, 8 px for cards and dialogs) and type in `till/web/src/styles.css`; dark mode redefines the colour tokens. Icons are one small set drawn in `components/Icon.tsx` (nothing is downloaded); an icon always sits next to a word, or the button has an `aria-label`.

**Sizes:** the till is laid out for 1366 x 768 and a 1024 x 768 touch tablet, and stacks on a phone (cart under the search, status chips on their own row, tables scroll inside their own box). Lower-priority chips (register, rate) wait below 1180 px so the header never wraps on a tablet.

**Speed:** only the till and the sign-in are in the first download (about 340 kB, 106 kB compressed, down from 443 kB); every other screen is fetched the first time it is opened and is kept for offline use by the service worker. Fonts are two Latin and Arabic families, woff2 only.

## 1. Checkout (main till)

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Darwish Market   ● Online   Register #3 · Sara   Rate 1$ = 90,000 LL        [Hold▾2] [Menu ☰]│
├───────────────────────────────────────────────┬──────────────────────────────────────────────┤
│ 🔍 Scan or search product…  (F2)   [Customer: Walk-In ▾]                                     │
│───────────────────────────────────────────────┤  CART                                        │
│  Quick categories                             │  # Item                 Qty    Price   Total │
│ [Grocery][Snacks][Drinks][Dairy][Hygiene]…    │  1 Cedars silver towel   1 −+  75,000  75,000│
│                                               │  2 Crispy chocolate      2 −+  50,000 100,000│
│  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐ │  3 Uno laban 1kg         1 −+ 160,000 160,000│
│  │ img    │ │ img    │ │ img    │ │ img    │ │                                              │
│  │Starbuck│ │Master  │ │Uno     │ │Laziza  │ │ ─────────────────────────────────────────── │
│  │2.5$    │ │50,000  │ │160,000 │ │…       │ │  Subtotal                         335,000    │
│  └────────┘ └────────┘ └────────┘ └────────┘ │  Discount (F6)                          0    │
│  (tap to add; hidden on small screens)        │  Rounding                           +0       │
│                                               │  ┌────────────────────────────────────────┐ │
│                                               │  │ TOTAL        335,000 LL     ≈ $3.72    │ │
│                                               │  └────────────────────────────────────────┘ │
│                                               │  [ Clear (Esc) ]  [ Hold (F4) ]  [PAY (F9)] │
└───────────────────────────────────────────────┴──────────────────────────────────────────────┘
```

**Browsing the catalog.** Next to the search box is a **Browse catalog** button (it reads **Hide catalog** while open). It shows every active product from the till's own copy of the catalog, so it works offline too. First comes a **grid of squares, one per category**: an icon, the category name and its number of products. Squares are sorted by name with **No category** last, and a category without products is not shown. The icon is chosen from the words in the name (drinks, dairy, snacks, hygiene, household, grocery; English or Arabic) and is a plain box when the name is not recognised; **No category** is a folder (`lib/categoryIcon.ts`: add a word there to teach it a new one). Pressing a square replaces the grid with that category's products (sorted by name) under a header with its name, and an **All categories** button goes back to the grid. Pressing a product adds it to the cart and leaves the category open, so several items can be picked in a row. Typing in the search box shows the search results instead; clearing the box brings back the same view. Hiding the catalog and showing it again starts at the grid. While the catalog is open the "Last item" card is not shown, to leave the room.

Behaviour: scanner input is captured globally (no focus needed). A beep sounds on success and an error tone on failure. The last scanned item is highlighted. Qty `−/+` and tap-to-type are supported. A swipe or `Del` removes a line.

## 2. Payment dialog

```
┌──────────────────────── PAY ────────────────────────┐
│ Total due            335,000 LL        ≈ $3.72       │
│ Customer: [ Walk-In ▾ ]   (credit needs a registered │
│                            customer)                 │
│ ┌ Cash ┐ ┌ Whish ┐ ┌ OMT ┐        (use several)      │
│  Cash LBP  [  200,000 ]  quick: [335,000] [500,000]  │
│  Cash USD  [        0 ]  quick: [$1] [$5] [$10]      │
│  Whish LBP [  100,000 ]                              │
│  OMT LBP   [   35,000 ]                              │
│                                                      │
│ Received          335,000 LL                         │
│ CHANGE (cash)           0 LL                         │
│ REMAINING (on account)  0 LL                         │
│                                                      │
│        [ Cancel ]            [ COMPLETE (Enter) ]    │
└──────────────────────────────────────────────────────┘
```

- **Two columns.** The window is wide (880 px at most) so it fits a 1366 x 768 or 1024 x 768 screen without scrolling: on the left the total, the customer, the payment methods and their amounts; on the right the Received / Change / Left on account figures, any warning, and the on-account button; **Cancel** and **Complete** stay at the bottom. On a phone it is one column again.
- **One method at a time.** Only the boxes of the chosen tab (Cash, Whish or OMT: its lira and dollar amounts and its quick buttons) are shown; the other two are put away. Cash is chosen to begin with. What was typed under a method is kept when another tab is chosen and still counts toward the payment, and a small dot on its tab says it holds an amount, so nothing typed can be forgotten out of sight. Several methods can be combined by visiting each tab.
- **Put it all on account.** With a registered customer chosen, this button sells on credit with nothing paid now: the whole total is added to their balance (the same as Complete with every amount empty, made explicit). It is not shown for Walk-In.
- Short or empty payment with **Walk-In**: inline error "Select a registered customer", and Complete is disabled.
- Short or empty payment with a **registered** customer: a "Remaining 135,000 LL goes on account" line appears and Complete is enabled.
- Change is cash only. A Whish/OMT amount above the total is flagged.
- Debts screen: customers who owe, with **Receive payment** (method + amount) and their open sales.

## 3. After-sale

```
┌───────────────────────────────┐
│ ✔ Sale 24087 completed        │
│ Change: 65,000 LL             │
│ Receipt: ● Printed            │
│ [Reprint] [New sale (Enter)]  │
└───────────────────────────────┘
```

If any item is now at or below its own low-stock threshold, a non-blocking "Low stock: Uno laban 1kg (2 left)" notice appears here. It never stops the sale. If the printer fails, a non-blocking warning appears with **Retry** or **Use browser print**. The sale is already saved.

## 4. Receipt (80 mm, 42 columns, English/ASCII only)

The USB printer has no Arabic code page, so lines use each product's English `receipt_name`. Anything else non-ASCII prints as `?`. Prices are tax-inclusive and no tax line is printed. The example below is a part-paid sale to a registered customer.

```
        DARWISH MARKET
     lebanon , Beirut
        Tel 71479893
------------------------------------------
Receipt #24087       2026-10-19 13:42
Cashier: Sara        Register: 3
Customer: ahmad darwish
------------------------------------------
Cedars silver towel
   1 x 75,000                     75,000
Crispy chocolate
   2 x 50,000                    100,000
Uno laban 1kg
   1 x 160,000                   160,000
------------------------------------------
Subtotal                         335,000
TOTAL (LL)                       335,000
          ≈ USD 3.72  @ 90,000
Cash LBP                         200,000
Whish                            100,000
Remaining                         35,000
Account balance                   35,000
------------------------------------------
            Thank you!
       ||||||||||||||||||||||||
              24087
```

## 5. Register open / close

```
OPEN REGISTER  (this till)               CLOSE REGISTER  (this till)
 Opening cash            USD     LBP      Cash           Expected     Counted    Variance
 Cash                  [  70] [3,225,000] Cash USD          182.50   [ 182.50 ]      0.00
 (pre-filled from what this till            Cash LBP     4,870,000 [4,860,000 ]  −10,000 ⚠
  counted at its last close)               Sales 80 · Customer payments 3 · Refunds 1
 [ Open ]                                  Movements: cash out 200,000
                                           [ Print Z-report ]   [ Close ]
 Whish Money and OMT are not on this screen: they belong to the branch and are counted by a
 manager on the Wallets page (Money menu). A cashier sees no "Expected" while the shop counts blind.
```

Each till has its own register: opening and closing are the till's **cash**, in USD and LBP (`docs/13-branch-wallets.md`). Whish and OMT belong to the branch, kept as a ledger and counted by a manager on the Wallets page; they are bookkeeping and nothing is read from those services. The sketch above is of the original one-till screen, redrawn 2026-12-03 for the per-till cash rule.

## 6. Manager screens

```
DASHBOARD (live)
┌────────────┬────────────┬────────────┬────────────┐
│ Sales today│ Orders     │ Avg basket │ Profit     │
│ 9.8 M LL   │ 84         │ 116,700    │ 1.6 M LL   │
├────────────┴────────────┴────────────┴────────────┤
│ Sales by hour  ▁▂▃▅▇█▆▅▃▂      │ Top items         │
│                                  │ 1 Master chips …  │
├─────────────────────────────────┼───────────────────┤
│ Low stock (12)  Near expiry (5) │ Open registers (1)│
└─────────────────────────────────┴───────────────────┘

PRODUCTS                                 [ + New product ] [ Import CSV ]
 Search…  Category ▾  Brand ▾  Supplier ▾   ☐ Show hidden products
```

Each row also shows **Low at**, the product's own low stock threshold (empty when it has none); it is set in the product form as **Low stock threshold**: a number box, with a **No alert for this product** tick box next to it that switches the box off (ticked by default for a new product). 0 is accepted and means "when there are none left"; only the tick box means "never", and saving it updates the Low stock badge and list at once. On the **Lists** page the names in the **Categories**, **Brands** and **Suppliers** tabs are links: pressing one opens the Products page with that category, brand or supplier already chosen (`/products?categoryId=3`, `?brandId=3`, `?supplierId=3`), so its products can be browsed, edited and filtered further; the other lists are plain names. The **Category**, **Brand** and **Supplier** boxes list every category, brand and supplier (first entry "All categories" / "All brands" / "All suppliers"). They narrow the list together with each other, with the search and with "Show hidden products"; when nothing matches the page says "No products match these filters." The filtering is done by the server (`GET /products?categoryId=&brandId=&supplierId=`), so it covers the whole catalog, not just the rows already loaded.

```
 ┌───┬──────────────────────┬──────────────┬────────┬───────┬──────┐
 │img│ Name                 │ Barcode      │ Price  │ Stock │ ⋮    │
 └───┴──────────────────────┴──────────────┴────────┴───────┴──────┘

LOW STOCK (most urgent first): Product · Qty · Threshold · Supplier · [ + Purchase ]   (threshold is edited per product)
PURCHASE: supplier ▾ · scan items to add · qty/cost per line · [ Receive stock ]
REPORTS: Sales · Items · Categories · Cashiers · Register Z · Margin · Receivables  [CSV]
```

## 7. States to design

Empty cart · unknown barcode · duplicate-barcode picker · out of stock (blocked, manager override) · pending-sync badge ·
printer error · session expired (PIN re-entry, cart preserved) · manager approval prompt (name and password) · loading skeletons · credit blocked for Walk-In · customer account screen · RTL layout for the screen (receipts stay English).
