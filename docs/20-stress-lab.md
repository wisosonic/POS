# 20 · The stress lab (`stress-lab/`)

A tool for pushing the whole chain hard: HQ, several branch servers and many tills, all real processes, with the busy shop of a large chain simulated against them. You describe the chain on a screen (how many branches, of which kind, how many tills in each, how busy), press Start, watch it, press Stop, and read a report. Every run is kept.

It is a **developer and owner tool**, not part of what a shop runs. It lives in its own folder like the other projects, but unlike them it is **not able to run alone**: its whole job is to start the other projects, so it needs `branch-server/` and `cloud-hq/` (and their `node_modules`: `npm run setup`) next to it, or `STRESS_REPO=<folder>` pointing at them. It imports nothing from them; it starts them as processes and talks HTTP, like the sandbox test does (`docs/11` §8.5).

## 1. What a run does

```
 stress-lab backend (:4500)                      the chain it builds, on this PC, in a temp folder
 ┌────────────────────────────┐   spawns   ┌──────────────────────────────────────────────┐
 │ run engine                 │──────────▶ │ HQ (:random)                                 │
 │  phases, virtual tills,    │            │ branch 1 .. branch N (:random each, own DB)   │
 │  metrics, invariants       │   HTTP     │   sale branches: tills sell                  │
 │ runs store (JSON on disk)  │──────────▶ │   stock branches: warehouses (no tills)      │
 └────────────▲───────────────┘            └──────────────────────────────────────────────┘
              │ /api (polled once a second)
 stress-lab screen (Vite :5175, served by the backend when built)
```

Phases (the screen shows the current one): **preparing** (a temp workspace, free ports) → **starting HQ** → **starting branches** (each with its own database and admin) → **connecting** (every branch enrolled at HQ with a one-time code, kinds as configured) → **loading the catalog** (the product list is imported at HQ in one CSV and every branch pulls it through the real sync) → **preparing tills** (cashiers, customers, one enrolled device token per till, one register opened per till) → **running** (the traffic, for the chosen duration or until Stop) → **draining** (traffic stops; wait, up to a limit, for every branch to finish sending to HQ) → **verifying** (the money checks) → **finished**. A run that is stopped goes through draining and verifying as well, so a stopped run still has a real report; a run that cannot start says why (**failed**) and keeps the logs of the program that broke.

The tills are **virtual**: each one is a loop that sends requests straight to its branch server with its own device token and a cashier's sign-in, the way the real till's screens do (the till's own small server and the browser are not part of the load; the branch server is what is being tested). A till makes a sale every so often (random, with the busy and quiet moments a shop has), and now and then a return, a payment from a customer who owes, a manager opening the dashboard or a big report.

## 2. The configuration

One JSON document, checked on the server with Zod (every number has limits; nothing from the screen is ever a path or a command):

| Setting | Meaning | Default |
|---|---|---|
| `name` | what to call the run | a generated name |
| `branches[]` | each `{ kind: 'sale' or 'stock', tills }`; `tills` counts only for a sale branch (a stock branch is a warehouse and has none, docs/15 §3) | 3 sale branches of 5 tills, 1 stock branch |
| `catalog.products` | products imported at HQ (every branch pulls them) | 3000 |
| `catalog.customers` | registered customers per sale branch | 200 |
| `traffic.durationSeconds` | how long the traffic runs (Stop ends it sooner) | 120 |
| `traffic.rampUpSeconds` | tills start at spread-out moments over this time instead of all at once | 20 |
| `traffic.salesPerMinutePerTill` | the average rate of one till (a busy real till is 2 to 4) | 6 |
| `traffic.mix` | the share of sales by payment kind: exact cash, cash with change, USD, wallet split, OMT, on account | a typical mix |
| `traffic.returnsPercent` | of sales, taken back by a manager | 1.5 |
| `traffic.managerReads` | each sale branch's manager opens the dashboard every N seconds and an all-history report every M | 10 s, 45 s |
| `traffic.hqReads` | HQ staff read chain reports every N seconds | 15 s |
| `traffic.backupEverySeconds` | HQ and every branch take a backup this often WHILE the tills sell (0 = never; the soak test uses 1800) | 0 |
| `limits.drainSeconds` | the most to wait for the branches to finish sending to HQ | 60 |
| `limits.keepData` | keep the databases after the run (they can be large) | no (logs are always kept) |

The screen shows, as you type, the **load you are asking for** (tills in total, sales per second, requests per second) and a warning when the chain is too big for this PC (every branch server is a real process, and the load generator shares the machine with what it tests: the report records how busy the PC was, so a result can be read in that light).

Limits: up to 12 branches, 60 tills per branch, 200 tills in all, 20,000 products, 48 hours, 1,200 sales a minute per till.

## 3. The report

Each run has one report, kept as JSON in `stress-lab/data/runs/<id>/` (`run.json` status and phases, `report.json`, `series.json` the per-second figures, `logs/` what each program printed). The screen shows:

- **Verdict** and the headline figures: sales made, sales per second (target and achieved), errors, p50 / p95 / p99 of a sale, how long the chain took to catch up after the traffic stopped.
- **Per branch**: tills, sales, rate, latency percentiles, errors, how far behind HQ it got (and when it caught up).
- **Per kind of request**: sale, return, customer payment, dashboard, reports at the branch, reports at HQ.
- **Charts over time**: sales per second per branch, latency p95, errors, sync backlog, and how busy this PC was (CPU and memory).
- **Checks (the money must add up)**: for every branch database, read-only: integrity, no broken references, no two sales with one receipt number, every customer's balance equals what their open sales add up to, every product's stock equals the sum of its movements, every sale paid + owed = total, every register's running figures equal what is rebuilt from the rows; and for the chain: **HQ holds exactly what every branch holds** (rows and sums per table, per branch). Any failure makes the verdict a fail and names it.
- **Errors**: counted by kind and status, with the first few examples; **logs** of each program.
- **The configuration used**, and a button to run it again.

A verdict is **pass** (no failed check, no failed request beyond what a stop caused), **degraded** (nothing lost, but the chain did not reach the asked rate or did not catch up in time) or **fail** (a check failed, or sales were lost or doubled).

## 4. What it is for, and what it is not

It answers "what does this chain do under this load": where it slows, whether anything is lost or doubled, how far sync lags. It does **not** replace the single-server load test (`npm run test:load`, `docs/09`), which hits one branch much harder for a short time; this one is about **many servers and many tills together** and how they stay in step.

Not covered: the browsers and the till's own small server (one real till is tested in the sandbox test); real hardware; a network between the machines (everything is on this PC, so there is no latency or packet loss between branches and HQ); a real customer's catalog and habits (the products and the traffic are invented). The numbers are indicative; compare runs on the same PC.

## 5. Safety

The backend listens on 127.0.0.1 only and checks `Host` and `Origin` (a web page on the internet cannot start a run through your browser). It runs one chain at a time. It writes only inside its own `data/` folder and the system temp folder, deletes only what it made, and never touches the repo's own databases or the real shop's data: every program it starts gets its own data folder through its environment. A chain's passwords and tokens are random for the run, kept in memory, never written to the report, a log line or the screen. Stopping the lab (or a crash) stops every program it started; a program left over from a dead lab is found and stopped by the next start (pid file in `data/`).

## 6. Built in slices

| Slice | What | Status |
|---|---|---|
| S1 | The engine: configuration, processes, the phases, virtual tills, metrics, the money checks, the report; a command-line way to run it. A small real run is the test. | **built** (2026-11-30) |
| S2 | The backend API and the runs store (start, stop, list, report), localhost-only. | **built** |
| S3 | The screen: configure, run and watch, stop, the list of runs, each run's report. | **built** |
| S4 | Stock-branch traffic (requests from shops, pick lists, shipments, receipts, central purchases) and the chain-wide reads at HQ under load. | not built: a stock branch is a real, connected branch that syncs and is checked, but nothing asks it for stock yet |
| S5 | Large-scale tuning: many branches at once, comparing two runs side by side. | not built |

## 7. Using it

```
npm run setup                 # once: installs every project, the lab included
npm run stress                # the lab (API :4500, serves the built screen)      or:  stress-lab\run.bat  (API + Vite screen :5175, one window)
npm run build --prefix stress-lab    # build the screen so the lab serves it itself
npm run stress:run -- --preset tiny  # one run from the command line (--preset tiny|small|medium|large|soak, --config file.json, --duration 60, --seed 7)
npm run stress:soak           # the soak test: eight hours, see section 10 (turn the PC's sleep off first)
npm run test:stress           # the lab's fast tests (61)
npm run test:stress:run       # the real-chain tests: a chain of programs, five scenarios, about a minute (needs branch-server and cloud-hq installed)
```

The API the screen uses (`stress-lab/src/app.ts`, all under `/api`, JSON; Host and Origin must be this PC's):

| Call | What |
|---|---|
| `GET /setup` | defaults, the starting points, the limits, this PC, what is missing for a run to start, the run going now |
| `POST /preview {config}` | the configuration as understood (defaults filled in) and what it asks of this PC; 400 with `issues` when it is not valid |
| `POST /runs {config}` | starts a run (201 `{id}`); 409 `RUN_BUSY` if one goes; 422 `CANNOT_START` if the other projects are not installed |
| `GET /runs`, `GET /runs/:id` | the list (newest first), or one run: summary, configuration, `live` while it runs, `report` once it ended |
| `GET /runs/:id/series` | the figures over time (sales by window and branch, the PC, the sync backlog) |
| `GET /runs/:id/log[?program=hq\|branch-N]` | the lab's own log, or the end of what a program printed |
| `POST /runs/:id/stop` | ends the traffic (202); the chain still catches up and is checked |
| `DELETE /runs/:id` | deletes a run that is not running |

## 8. How it was made, and what it showed

- **A real chain is built from the other projects as programs.** HQ first (its own admin, the catalog imported in ONE call through `POST /products/import`), then each branch (own database, own admin, `BACKUP_AT` and `BACKUP_DIR` moved so a backup never lands in the repo), connected with a one-time code like a person would; the lab waits until HQ says no branch has anything left to pull. For every sale branch: a manager, one cashier and one enrolled device token per till (`POST /terminals`, `/terminals/enrol`; the seeded T1 is switched off, or the branch would stay in its one-till mode), customers with phones, one open register per till.
- **The branch servers run in development mode** (no `NODE_ENV=production`): production turns on the sign-in rate limit, and hundreds of cashiers signing in within a minute would be refused. Tokens last 15 minutes, so every virtual person signs in again every ten.
- **Prices must be the till's own.** A sale carries the unit price in LBP, and a different one is a price override that needs a manager's approval; the lab therefore prices carts with its own copy of `shared/` (a mirror of `branch-server/shared`, kept by `npm run check:copies`).
- **Measured on this PC (12 cores, 15.7 GB), 2026-11-30:** a tiny chain (1 shop, 2 tills): pass, 22 sales, p95 8 ms. A small chain (2 shops of 4 tills and a warehouse, 1,000 products, 90 s): pass, 155 sales at 1.7 a second, p95 7.6 ms, 29 checks passed. The heavier run is in `docs/PLAN-MULTI-BRANCH.md`.
- **Tests:** 47 unit tests (configuration limits and refusals, statistics, the product file, the sale model priced like the till, the report and verdict rules, the store, the API including Host/Origin and path attempts) and 5 real-chain tests (a pass that also checks nothing is left running or in the temp folder and that no token or password reached a file; a stop mid-traffic that still gives a checked report; a stop while still building; a chain that cannot be built; the lab closing).
- **Bugs the tests and screenshots caught while it was made:** the static files of a freshly built screen were not served until the lab restarted; a program that could not be started at all (its folder missing) would have hung the run or ended the lab; charts drew NaN for a run saved without its window size; an unsized icon filled the Start button; fields in one row sat at different heights.

## 9. Known limits

- The tills are virtual and call the branch server directly: the till's own small server and the browser are not in the load (one real till is covered by `npm run test:sandbox`).
- Everything is on one PC, so the load generator and every server compete for it. The report records the processor and memory, but a result still says as much about this PC as about the chain. Compare runs on the same PC.
- The sync status of every branch is read every 5 seconds during the run (it counts a few tables): gentle, but it is a request the branch would not otherwise get.
- The catalog and the traffic are invented. A stock branch has no traffic of its own yet (S4).
- The screen has no browser test of its own yet; it was checked by hand in both themes (screenshots, hover, a live run and a stop).

## 10. The soak test (2026-11-30)

A speed test asks how fast; a soak test asks **what slowly gets worse**: a program whose memory keeps growing, a write-ahead file that is never folded back into the database, a sale that is slower in the eighth hour than in the first, a backup that fails at 03:00 while the tills sell. `npm run stress:soak` (the preset `soak`) runs three shops of twelve tills at a steady 6 sales a minute a till (about 2 sales a second a shop, more than a real shop makes), a manager's all-history report every minute and HQ reading the chain every 30 s, for **eight hours**, with a **backup of HQ and every branch every half hour while the tills sell**. About 170,000 sales go through, so the databases grow to a size a shop reaches in months.

**What it adds to a run:**
- **The watch:** every 30 s, the memory of every program (read from the system, never from the programs) and the size of every database and its `-wal` file. Each sample is also appended to `watch.jsonl` in the run's folder as it is taken, so a run that is cut short (the PC slept, the lab died) still leaves them. The report has a table (memory once the traffic had settled, at the end and the most; the database at the start and the end; the largest write-ahead file) and the series file has every sample.
- **First against last:** the 95th percentile of the sales in the first tenth of the traffic (after the ramp-up and 30 s) against the last tenth (at least a minute each).
- **The verdict:** a run of half an hour or more is **degraded** (never a pass) when a program's memory grew by more than half and more than 150 MB after it had settled, a write-ahead file passed 256 MB, the last stretch's sales have a p95 more than twice the first's and more than 50 ms above it, a backup taken during the traffic failed, or the PC (or the lab) stood still for more than 90 s (a gap in the watch: sleep). Shorter runs only get the table. A failed money check is still a **fail** before any of this.
- **A backup under load** is a request like any other: its time is in the report ("Backup, taken while selling"), and what it does to the sales is in the sales' own figures. HQ's own backup folder is now inside the run's folder too (it used to be the project's, which a run crossing 02:00 would have written into), and every program keeps only its last 3 backups, so the temp folder does not fill up (sixteen copies of three growing databases would be gigabytes).

**Before you start it:** turn the PC's sleep and hibernation off (Settings, Power) and keep it plugged in; close what you do not need; do not start another heavy job on it. The lab is one process on this PC, so if the PC reboots the run is lost (the databases are temporary and the report is written at the end; `watch.jsonl` and the log stay). Stop it with Ctrl+C (the chain still drains and is checked) or from the screen. The preset's figures are a starting point: copy it to a file and change it (`--config`) for a different chain or length; `--duration 1800` gives a half-hour trial with the same traffic.

**What it does not cover (yet):** stock transfers, central purchasing, payroll and attendance are not in the traffic; the tills are virtual (no browser, no till program); the data starts empty and grows during the run rather than starting as a year of history (the generated shop of `docs/09-load-test.md` §7 is a different tool); one PC and one disk. A pass says "nothing drifted in eight hours of this traffic", not "nothing can".

Progress and what was measured are in `docs/PLAN-MULTI-BRANCH.md`.
