# 24 · Replacing a lost branch server: restoring its history from HQ

**Status:** slice 1 and slice 2 built and tested, 2026-12-03 (§4, §9, §10). Written for whoever changes sync or recovery. Read `docs/12-sync-and-hq.md` (§3 going up, §14 verify, §22 what goes up, §24 the daily control), `docs/07-operations.md` (backup and restore) and `docs/23-first-run.md` first.

## 1. The problem, and the hazard that makes it urgent

A branch's PC dies. The nightly backup is the first way back (`docs/07` §6), but it is at most a day old, and it may be missing (the drive died with the PC). **HQ already holds a mirror of everything a branch recorded** (35 tables, the same columns, keyed `(branch_id, id)`), so the history can come back from HQ.

**The hazard, found while reading the code (HQ `applyFacts`):** HQ stores what a branch sends with an **unconditional upsert** by `(branch_id, id)`. A replacement server that connects under the dead branch's identity starts again at sale 1, and its first sale **silently replaces HQ's copy of the old sale 1**; if the receipt number also collides with a different old sale, the whole batch fails instead. Nothing today stops this. It is reachable by the ordinary path (revoke the branch, make a new code, connect a fresh install), and by restoring an older backup and carrying on selling. So the first job is not the restore: it is **making HQ refuse a branch whose database is not the one it has been talking to**.

## 2. What HQ can and cannot give back

| Comes back from HQ | Why |
|---|---|
| Everything in `SYNC_TABLES`: sales and their items and payments, returns, customer payments, stock movements, registers (sessions, balances, movements), expenses, purchases, wallets, services, transfers (shipments, receipts), stock requests and pick results, central-purchasing receipts, customers (with balances), chain payments, attendance punches, order fulfilment | HQ's mirror has the same columns |
| The catalog, prices, rates, employees, branch directory, orders for this shop, drivers | HQ owns them: they come down by the ordinary pull from cursor 0 |
| **Derived, rebuilt after the rows are in:** stock levels (the sum of the stock movements per product and warehouse), the number counters (above the highest receipt number), register figures (they are in the synced balances) | They are caches of synced rows |

| Does **not** come back (HQ never had it) | What happens |
|---|---|
| **The shop's accounts** (names, password and PIN hashes) | The replacement starts with its own first admin (the first-run page). History keeps the **numbers** of the people who made it: the restore makes an **inactive placeholder** account ("Former user 7") for each number the replacement does not already use, so history stays attributed; an admin can reactivate one and set a password, or make new accounts. **Known limit:** a number the replacement's own accounts already use (the first admin is number 1, and the dead shop's first admin was probably number 1 too) is NOT replaced: the old records of that number then show as that account. The history rows cannot be changed (they must equal HQ's), so this is the price of making the admin before the restore |
| Tills and their device tokens, the print agent | The tills enrol again (Settings → Tills) |
| The shop's settings (name, receipt text, printer) | Typed again (the first-run page asks for the name) |
| Which sale each customer payment settled (`payment_allocations`) | Each sale's own paid and rest figures are synced and exact; the per-payment split is not recoverable |
| The audit log, holds, approvals, stocktakes, the delivery runs of online orders, sign-in history | Lost with the PC. The audit log is the one that hurts: HQ's own audit says what HQ did, not what the branch did |
| Sales made on the dead PC that had **not yet reached HQ** | Lost. This is why the sync sends within seconds and why nightly backups still matter |

Say this plainly on the screen: a restore from HQ recovers the money and stock history, not the shop's accounts, tills or settings.

## 3. The decision

1. **A database has an identity.** Each branch database makes a random **instance id** the first time it runs, and sends it with every call to HQ (`X-Branch-Instance`). HQ keeps the instance id it first saw for the branch.
2. **HQ refuses a branch whose instance id differs from the one it knows** (`409 BRANCH_RESTORE_REQUIRED` on facts, control and status). Pulling HQ's own data and the ping still work, so the branch can show why. This closes the hazard of §1 for a fresh install, an older backup restored with the tool (which gives the restored copy a **new** instance id) and a connection with a new code. A branch HQ has never heard an instance id from (every branch before this change) simply has its first one recorded.
3. **A person at HQ decides, on the Branches page:** *Replace this server* (admin) revokes the old token, makes a **replacement code** (30 minutes, once) and marks the branch **restore pending**. The branch's own token rotation with a new code, for the SAME database, stays what it was: the instance id is the same, so nothing is refused and nothing is restored.
4. **The replacement connects with the code** (Settings → HQ link → "I have a one-time code", the same box as any code). HQ answers that a restore is pending. The branch must be **a fresh install** (every synced table empty, apart from the walk-in customer every install starts with: a sale, a register session, a stock movement or a customer of its own makes it "used"): anything else would mix two histories, and the screen says to start from a fresh install.
5. **The branch restores, with selling stopped and nothing sent.** It first pulls HQ's own data as usual. Then it asks HQ for the plan (the tables with their counts and highest ids, and which users and warehouses the rows refer to), makes the placeholders, and pulls each table's rows **in dependency order, a page at a time, each page in ONE transaction with the cursor**, so a restart resumes where it was. The rows go in with their original ids with capture off (nothing is queued to go back up), then the derived figures are rebuilt.
6. **HQ verifies before anything resumes.** The branch sends its own fingerprint per table; HQ compares with its mirror's (`tableDigest`, the same comparison as the daily control). **Only when every table agrees** does HQ clear the restore and accept facts again. The branch then starts capture **with the restored rows marked as already sent**, so the next sale is the next id and nothing old is sent again.
7. **While a restore is needed, pending or running, the branch refuses every route that records something** (`409 RESTORE_IN_PROGRESS`; an allow-list of the routes that stay open: sign-in, settings, users, tills, the link to HQ, backups). A new route that records a fact is refused until someone allows it on purpose, so a forgotten route cannot collide ids. The till says so.
8. **A failed restore is final for that server.** The history tables are append-only, so a half-restored database cannot be cleaned: the screen says to install a fresh server and replace again. (A resumed restore after a restart is not a failure: it continues.)

## 4. Slices

- **Slice 1 (this build):** §3 as written: the instance id and the refusal, replace and the code, the restore engine (plan, pages, placeholders, derived figures, verification), the selling stop, both screens (English and Arabic), tests, docs.
- **Slice 2 (built, §10):** a nightly backup supplies the accounts, tills, settings and audit log; HQ supplies the history. They are used together WITHOUT merging: the fresh server adopts the backup's own tables (`npm run adopt-backup`), then is replaced from HQ as in slice 1. A backup restored over a connected branch with the restore tool still gets a new instance id and HQ refuses its facts; the way out is this. A database file copied back by hand (not with the restore tool) keeps its instance id and cannot be recognised: use the tool.

## 5. What this does not do

It does not recover the shop's accounts, tills or settings (§2); it does not merge two histories (a backup's history is never put next to HQ's: HQ's wins, §10); it does not make HQ's own restore easier (`docs/17` §6); it does not change the daily control.

## 6. Safety rules to keep

- **Never let a facts call succeed from a branch whose instance id differs from the one HQ holds**, and never "fix" a refused branch by letting it push: pushing is exactly the overwrite.
- A restore writes with **capture off** and never queues rows to HQ. The snapshot of what already exists is marked done at the end, not run.
- The placeholder accounts are **inactive with a password hash nobody can match**; they exist so history keeps its numbers.
- The restore endpoints answer **only the branch's own rows** (the token decides, never a parameter), only while a restore is pending or running, and never return another branch's data.
- No secret (token, code, hash) goes into a log, an audit row or an answer.

## 7. Tests

HQ with a real source branch and a real fresh replacement: the replacement gets back every table (fingerprints equal), stock and counters, can sell afterwards without touching an old id, and HQ's old rows are unchanged; a fresh install connected the old way (a new code, no replace) is refused and changes nothing at HQ; the same database reconnecting with a new code is not refused; restore resumes after a stop; a branch that is not fresh refuses to restore; selling is refused during the restore; only an admin can replace; the restore endpoints serve only their own branch and only during a restore. `npm run drill:restore` (`scripts/restore-drill.ts`) is the run with real programs: it loads a generated shop (`make-shop`) into a real HQ's mirror, replaces the branch and restores a fresh server, then checks counts, sums, stock = ledger, balances, foreign keys and that the next sale takes the next number. On a year-long shop (276,686 rows, 29,531 sales) the restore took 84 s (about 3,300 rows/s), the restored file is 44 MB, and HQ answered `/healthz` meanwhile at p50 15 ms, p95 22 ms, worst 24 ms. (The first run stalled HQ for 0.8 to 5.4 s at the end: the final fingerprint check read whole tables inside one transaction. `tableDigest` now reads 2,000 rows at a time, gives the event loop a turn between pages, and runs before the transaction opens; keep it that way.) Products that share a barcode are folded into the first one with that code (as Menu > Duplicate barcodes does, because HQ allows one active product per barcode), so every sale line has a home and the drill checks that no line was left out (on the generated shop 138 products fold and the 29,531-sale restore takes about 30 s with HQ's worst answer under 100 ms). A real browser run and a run on the live host are not built.

## 8. Open points for the owner

- Placeholder names are "Former user N" (HQ never held names). If you want names to survive a lost PC, the branch would have to send its user list (names only, never password hashes) to HQ: a decision of its own.
- The audit log of the dead branch cannot be recovered.

## 9. Progress

**Slice 1 is built** (2026-12-03):
- **The guard:** every branch database makes an instance id (`sync_control.instance_id`, branch migration 0034) and sends it with every call (`X-Branch-Instance`, `INSTANCE_HEADER` in the shared core); HQ keeps the first it hears (`branches.instance_id`, HQ migration 0028) and refuses facts, control and status with `409 BRANCH_RESTORE_REQUIRED` from a different one that has history to lose (`hasHistory`: sales, returns, stock movements, register sessions, customer payments, purchases or expenses). The restore tool gives a database put back from a backup a new identity.
- **Replace:** `POST /branches/:id/replace` (admin) revokes the token, clears the identity, marks the branch `pending` and makes a 30-minute code.
- **The restore:** HQ's `GET /sync/restore/plan`, `GET /sync/restore/rows`, `POST /sync/restore/start` and `/complete` (`modules/restore`); the branch's engine (`modules/sync/restore.ts`) with the order in `RESTORE_ORDER` (shared core), placeholders, the derived figures, the foreign-key check and the fingerprints.
- **Selling stops:** an allow-list gate in the branch's `onRequest` hook (`RESTORE_IN_PROGRESS`), a banner on the till, a card on Settings → HQ link.
- **HQ screen:** Replace server (with a question first), the restore state on the Branches page, the replacement code shown once, and `RESTORE_NEEDED` / `RESTORING` on the overview (monitoring).
- **Tests:** the shared order and columns (`sync-core.test.ts`), HQ's guard and restore routes (`restore.test.ts`, 13), a real HQ with real fresh branches (`tests/system/restore.test.ts`, 7: every one of the synced tables identical, stock and receipt numbers carried on, the next sale the next id, HQ's old rows untouched, placeholders, a connection dropped twice, the old way refused, a database that is not fresh refused, a stop making it final), the branch gate (`restore-gate.test.ts`, 8), the restore tool (`backup.test.ts`), and browser tests for the till card and banner and for the HQ screen.

**What the building showed (and the design now says):**
- A database made by the test seed is NOT fresh (it starts with stock movements and a customer): "fresh" is checked against every synced table except the walk-in customer, and a real fresh install has none.
- The restore needed one schema change beyond the identity: the trigger that refuses a sale in a closed register session is relaxed **only while a restore is running** (migration 0034), because the sales of long-closed sessions are exactly what is put back. The one-open-session-per-till rule is not affected.
- The restored rows are inserted with capture off and the snapshot is written as **done**, so nothing old is queued or sent again (checked: the outbox is empty and capture is on afterwards).

**Slice 2 is built** (2026-12-03), see §10.

## 10. Slice 2: adopt the backup's own tables, take the history from HQ

**Why not a merge.** A backup is a day old, and the rows that changed since (a customer's balance, a register closed, a sale's rest) cannot be written back into append-only tables, and rows the backup holds that HQ lacks would have to go up with ids HQ may already have used. Instead of reconciling two histories, the two sources each give what the other cannot: the **backup** gives the accounts, tills, settings and audit log (never at HQ), **HQ** gives the money and stock history (newer than any backup). Nothing is merged, so nothing can collide.

**The steps (manual 3 and docs/07 §6):** install a FRESH server and **stop before the first-run page**; with the service stopped run `npm run adopt-backup --prefix branch-server -- --from <backup file>` (the passphrase from `BACKUP_PASSPHRASE`); start the service and sign in with the OLD password; an HQ admin presses **Replace server** and the code is typed at Settings → HQ link, exactly as in slice 1.

**What `adopt-backup` copies** (`src/backup/adopt.ts`, columns the two databases share, one transaction): `warehouses`, `users` (same ids, same password and PIN hashes), `terminals` (a till's device token keeps working, so the tills do not need enrolling again), `store_settings`, `payment_methods` and `audit_log`. It replaces the fresh install's own seeded rows of the first five. It refuses (`NOT_FRESH`) a server that already has an account, an audit row, a sale, register or stock movement, or a link to HQ, and a backup with no active admin (`NO_ADMIN`); nothing is changed when it refuses. Because the real accounts are there with their numbers, the restore makes **no placeholder** for them (the known limit of §2 goes away for a restored shop); an account made after the backup was taken is still a placeholder.

**Not adopted, on purpose:** holds, stocktakes, the per-payment split of customer payments (`payment_allocations`), approvals, print jobs, sessions and idempotency keys (short-lived or tied to rows that come from HQ), and anything the backup holds that HQ never received: **a sale in the backup that had not reached HQ is lost** (the backup's history is not used at all).

**Tests:** `branch-server/tests/db/adopt-backup.test.ts` (4) and `cloud-hq/tests/system/restore.test.ts` (an older backup plus a newer sale only HQ has: the replacement ends identical to HQ, the accounts are the real ones, not placeholders, and it sells on).
