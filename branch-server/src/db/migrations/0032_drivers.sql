-- Drivers and delivery runs at the branch (P9c, docs/22 §10). HQ owns the list of this shop's drivers (drivers) and what a driver reports about an order
-- (driver_reports): both are only ever filled from HQ, with HQ's id as the id here. The shop owns the runs: when it sends orders out it picks a driver, and
-- the orders sent out together are one run. The driver's report does not move stock or money: the manager settles each order (cash counted, the sale or the
-- failure), so a driver can never put money in the books by himself.
CREATE TABLE drivers (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  active INTEGER NOT NULL
);
CREATE TABLE driver_reports (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL,
  driver_id  INTEGER NOT NULL,
  outcome    TEXT NOT NULL,
  cash_lbp   INTEGER NOT NULL,
  reason     TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_driver_reports_order ON driver_reports (order_id);

CREATE TABLE delivery_runs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  driver_id  INTEGER,                  -- NULL: sent out with nobody named (the manager records the outcome themselves)
  created_by INTEGER REFERENCES users (id),
  created_at TEXT NOT NULL
);
CREATE TABLE delivery_run_orders (
  order_id INTEGER PRIMARY KEY,        -- an order goes out once
  run_id   INTEGER NOT NULL REFERENCES delivery_runs (id)
);
CREATE INDEX ix_delivery_run_orders_run ON delivery_run_orders (run_id);
