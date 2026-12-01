# 06 · Cashier guide

**Written for:** the person who sits at a till and serves customers. No technical knowledge is needed. Keep this near the till.

**What this guide was written from:** the till's screens and the rules in `docs/03-user-stories.md`. Nobody has yet used it at a real till with a real printer, so in the first week ask your manager to read it with you and tell the owner what is unclear.

The screens can be English or Arabic: use the **EN / ع** switch in the top bar. Receipts always print in English letters, whatever language the screen is in.

## 1. The three rules to remember

1. **There is no tax to add.** The price you see is the price the customer pays.
2. **Stock never stops a sale.** If the screen says a product is low or at zero, sell it anyway. The manager is told.
3. **If the till says it cannot reach the shop server, you cannot sell until it can.** Your cart is kept. Do not ring the same sale up again (see Part 9).

## 2. Signing in and starting the day

1. Type your **Username** and **Password** and sign in. A cashier may also have a short **PIN**: it is only used to switch cashiers at a till that is already signed in (Part 8).
2. A new account is asked to **choose your own password** first. Choose one only you know.
3. **Open the register.** Count the cash in the drawer, then type it in: one amount in **LBP** and one in **USD**. The boxes start with what was counted when the last shift closed. If your count is different, type your count.
4. You cannot sell until the register is open. There is one register for each till. Anyone signed in on that till sells in it, and each sale remembers who made it.

## 3. Making a sale

The checkout screen has the **cart** on one side and the **search** on top.

| To do this | Do this |
|---|---|
| Add an item | **Scan the barcode.** Scanning the same item again adds one more. The search box is always ready for the scanner |
| Find an item with no barcode | Click the search box (or press **F2**) and type part of its name, in English or Arabic. Pick it from the list |
| Look through the shop | **Browse catalog**: pick a category square, then the product. **Hide catalog** closes it |
| Change a quantity | Use the **+ / −** buttons on the line, or type the number. Items sold by weight (kg) accept three decimals |
| Remove a line | The remove button on the line |
| Start over | **Clear** |

The total is in **LBP**, with the US dollar equivalent beside it and the exchange rate shown. The LBP total is rounded (to the nearest 5,000 unless the shop set something else); the line **Rounding** shows the difference.

### A product the scanner does not know
A red message appears. Do not guess a price. Search by name; if it is really not in the system, tell the manager.

### A different price or a discount
- **Discount (F6).** You may give a discount up to your shop's limit (10% unless the admin changed it). Above the limit, the screen asks for a **manager's approval**: the manager types **their own name and password** (never a PIN). That approval works once, for you, for that discount, for ten minutes.
- **Changing the price** of a line is the manager's only. The screen asks for the manager's name and password in the same way, and the receipt shows "price changed, approved by …".

## 4. Taking payment

Press **PAY (F9)**. Choose how the customer pays:

| Method | Notes |
|---|---|
| **Cash** in LBP or USD | Type what you were handed (**Exact** fills the total). The screen shows **Change (cash)**: **give back** that amount. Change is always given in cash |
| **Whish** or **OMT** | The system only writes down that it was paid. **Check that the money really arrived in the wallet before you press Complete.** The amount cannot be more than the total |
| A mix | Add one payment after another; each keeps its own method and currency |

Press **Complete**. The sale is saved and the receipt prints (**Receipt printed**). If the receipt did not print, the sale is **still saved**: use **Retry print**, or **Print in browser**.

### Customers and "put it on account"
- With no customer chosen the sale is for **Walk-In**. A Walk-In customer must pay in full.
- To sell on credit, first **Search customer** (or **+ New customer**: a name, and a phone number if they have one). Then, in the pay window, press **Put it all on account**, or take part of the money and leave the rest: the receipt shows **Remaining**. At a shop that belongs to a chain, the customer must have a **phone number** for a sale on account.
- A customer's debt is shown beside their name ("owes …").

### Hold a cart
**Hold (F4)** parks the cart while you serve someone else. **Held carts → Recall** brings it back. Held carts can be seen at the other tills of the shop.

## 5. Receipts

After a sale, **Print again** prints another copy. A second print is marked **DUPLICATE** and never opens the cash drawer. This is on purpose, so a reprint cannot be used to take money out.

## 6. When you made a mistake

| What happened | What to do |
|---|---|
| Wrong item rung up, **while your register is still open** | **Sales**, open the receipt, **Cancel this sale**. Give a reason. A manager types their name and password. Everything is put back (stock, drawer, the customer's debt) and the sale stays on record as cancelled |
| The customer brings goods back later | **Returns** (or **Sales → receipt → Return items**). Find the receipt by number or scan it. Choose the items (never more than were sold). A manager types their name and password. The refund is paid in cash and recorded |
| A cancelled sale you want gone from the list | **Delete for good…** on its receipt: a reason, the word DELETE typed, and a manager's approval. The records keep a note of who deleted it. This cannot be undone |

You cannot cancel a sale once its register has been counted and closed: use a return.

## 7. A customer pays what they owe

Go to **Debts**, find the customer and press **Receive payment**. Choose cash, Whish or OMT and the amount (never more than they owe). It is applied to their oldest unpaid sale first, and a receipt prints. A customer's **Sales** button (in **Customer accounts**) shows the sales behind the debt.

At a shop of a chain, a customer may also pay a debt they have at **another shop**: the system passes the payment on to that shop.

## 8. Changing cashier, clocking in, low stock

- **Switch cashier** (top bar): another cashier signs in with their PIN, without the first one closing the register.
- **Attendance** (menu): type your **employee code** and your **attendance PIN**. The first press clocks you in; the next clocks you out. That PIN does nothing else. The screen shows **Who is in**. If you forgot to clock in or out, tell the manager: it is corrected at HQ with a reason, never erased.
- **Low stock** (menu) lists what is running out, most urgent first. Tell the manager; you do not need to act.

## 9. When the till stops

| You see | What it means | What to do |
|---|---|---|
| A banner saying the till cannot reach the server, and PAY is greyed out | The cable, the switch or the branch server PC is down. The till tests every few seconds | Wait: the banner goes away by itself and your cart is still there. If it lasts more than a minute or two, tell the manager (check the cable and that the server PC is on) |
| **"This sale is not confirmed yet"** | The link dropped just as you pressed Complete, so nobody knows whether the server recorded it | **Do not ring the sale up again.** The till sends it again by itself and the server records it only once. You can sell again when it says the sale is confirmed |
| A sale stays on screen with a reason | The server refused it | Call the manager. They can try again or discard it with a reason |
| "Set up this computer as a till" | This computer is not yet enrolled | Call the manager or admin |
| The receipt did not print | The printer is off, out of paper, or its program is not running | The sale is saved. Fix the printer and press **Retry print**, or **Print in browser** |

## 10. Closing the register

1. Menu → **Close register**.
2. **Count the cash in the drawer** and type the amount in **LBP** and in **USD**. In most shops the screen does not show what the drawer *should* hold until you have typed your count, so count honestly.
3. Close it. The report shows **expected, counted and the difference**. A closed register cannot be changed afterwards.
4. Hand the cash over as the shop's routine says. **Whish and OMT are not counted by you**: they belong to the branch and the manager counts them.

## 11. What you cannot do (and who can)

| You cannot | A manager can |
|---|---|
| Change a price, or give a discount above your limit | Approve it at the till with their name and password |
| Cancel a sale or take goods back alone | Approve it at the till, or do it |
| See other cashiers' sales | See everyone's |
| See reports, change products or set the exchange rate | Reports and products. The exchange rate is the admin's (HQ's, in a chain) |

Never tell anyone your password. A manager's approval is always typed by the manager themselves.
