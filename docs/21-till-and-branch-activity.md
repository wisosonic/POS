# 21 · Health and activity: of the tills (at the branch) and of the branches (at HQ)

Two screens for two people. **The branch manager** sees every till of the branch: is it alive, who is at it, is its register open, what it has sold today, and by clicking one, what it is doing right now. **The owner at HQ** sees every branch: is it alive and in step with HQ, how many of its tills are working, what it has sold today and when it last sold.

## 1. What "health" and "activity" mean

**Health** is whether something needs a look. **Activity** is what is going on. A till or branch can be healthy and quiet, or busy and in trouble: the screens show both, never one standing in for the other.

### A till (decided 2026-11-30)

| State | Meaning |
|---|---|
| **Online** | the till answered (its heartbeat `GET /ping` comes every 5 s, or any other request) within the last 20 seconds |
| **Away** | last heard 20 seconds to 5 minutes ago (a screen asleep, a short network break) |
| **Offline** | not heard for more than 5 minutes, or not since this server started |
| **Not set up** | the till has no device token yet (never enrolled) |
| **Switched off** | an admin switched it off |

When a till was last heard is kept **in the server's memory** (`modules/terminals/watch.ts`), not in the database: a heartbeat every 5 seconds from every till must not become a write every 5 seconds. After a restart of the branch server every till reads "not heard yet" until its next heartbeat, a few seconds.

**Alerts** (a till with one needs a look; a code each, so a screen can word it and a test can name it):

| Alert | When |
|---|---|
| `OFFLINE_WITH_MONEY` | the till's register is open and the till has been offline for more than 5 minutes |
| `REGISTER_OPEN_LONG` | its register has been open for more than 14 hours (a shift forgotten) |
| `PRINT_FAILING` | a receipt for this till failed to print in the last 30 minutes |
| `PRINTER_AGENT_OFFLINE` | the till prints through a print agent, its register is open and the agent has not been heard |

**Activity** is read from what the till already recorded, never a second copy: sales (count, value, items, last sale, per hour of the shop day), returns, voids, customer payments, register movements, expenses, the register's opening and closing, print failures. "Today" is the shop's day (Beirut).

### A branch (at HQ)

HQ already knows whether a branch is reachable, caught up and in agreement (`GET /monitoring/branches`, docs/12 §32, docs/17). What it did not know is what the branch's **tills** are doing. Each branch therefore sends HQ a small **status report** every 15 seconds while it is online (`POST /sync/status`): its version, its tills (state, register open, sales today, alerts), today's figures, its last backup and how many records wait to go up. HQ keeps only the latest one per branch (`branch_status`, replaced each time). The HQ screen shows the report with its age, next to HQ's own health findings: a branch that has stopped reporting says so, with the time of its last report, instead of showing old figures as if they were now.

## 2. The branch server's API (manager and admin)

| Call | Answers |
|---|---|
| `GET /terminals/activity` | `{ generatedAt, summary, data[] }`: for every till its state, who is at it, its register, today's figures, alerts |
| `GET /terminals/:id/activity` | one till live: the same, plus the register's expected balances, sales per hour of today, and the last events (sales, returns, voids, customer payments, cash in and out, expenses, register opened and closed, print failures), newest first |

Both are manager-or-admin (rule 19 and the RBAC matrix). A cashier sees none of it.

### HQ's calls

| Call | Answers |
|---|---|
| `POST /sync/status` | the branch's report (branch token), every 15 s; HQ keeps the latest only |
| `GET /monitoring/activity` | every branch: status, reasons, report and its age (any HQ staff role) |
| `GET /monitoring/activity/:id` | one branch |

A branch counts as fresh for 60 seconds after its report; older, the card says "report out of date" and the figures are marked as from the last report.

## 3. The screens

- **At the branch (till app, Shop menu, manager):** *Tills*: a card per till (state, cashier, register since, sales today, last sale, alerts) with a summary line above; click a card for the live page of that till: status and alerts, today's figures, sales per hour, the register's balances, the feed of events, refreshed every 3 seconds.
- **At HQ (HQ screen, any signed-in staff):** *Branch activity*: a card per branch (health, tills online, registers open, sales today and the last sale, backlog), the ones needing a look first; click for that branch's tills, hours of the day and findings. Refreshed every 5 seconds.

## 4. Not covered

The till's **hardware** (printer, drawer, scanner) lives on the till PC and is not reported to the server today: the print agent's heartbeat and failed print jobs are the only printer signals. What a person has typed into a cart that is not yet a sale is not known to the server. Nothing here records history of health (no "was this till offline last Tuesday"): it is a live view, with what happened in the past visible only as the events that were recorded.
