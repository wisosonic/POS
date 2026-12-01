-- Drivers and delivery runs (P9c, docs/22 §10). A driver is an HR employee (employees, with the self-service account they already have) who is marked as a
-- driver for ONE sale branch. The branch decides who takes which order and groups orders into a run; the driver only REPORTS what happened (driver_reports:
-- delivered with the cash collected, or failed with a reason). The branch's manager settles it: counts the cash, and writes the sale or the failure.
CREATE TABLE drivers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL UNIQUE REFERENCES employees (id),
  name        TEXT NOT NULL,                             -- the employee's name when they were made a driver (it goes down to the shop)
  branch_id   INTEGER NOT NULL REFERENCES branches (id),
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at  TEXT NOT NULL
);

-- Which driver an order went out with, and how the shop settled it.
ALTER TABLE online_orders ADD COLUMN driver_id INTEGER;
ALTER TABLE online_orders ADD COLUMN run_id INTEGER;
ALTER TABLE online_orders ADD COLUMN cash_counted_lbp INTEGER;      -- what the shop counted when the driver handed the cash over
ALTER TABLE online_orders ADD COLUMN cash_variance_lbp INTEGER;      -- counted minus what was due (negative: short)
CREATE INDEX ix_online_orders_driver ON online_orders (driver_id, stage);
CREATE INDEX ix_online_orders_phone_key ON online_orders (phone_key, stage);

-- What a driver said, once per order, never edited. It goes down to the shop that sent the order out.
CREATE TABLE driver_reports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL UNIQUE REFERENCES online_orders (id),
  driver_id  INTEGER NOT NULL REFERENCES drivers (id),
  outcome    TEXT NOT NULL CHECK (outcome IN ('delivered', 'failed')),
  cash_lbp   INTEGER NOT NULL CHECK (cash_lbp >= 0),
  reason     TEXT,
  created_at TEXT NOT NULL
);
CREATE TRIGGER driver_reports_no_update BEFORE UPDATE ON driver_reports BEGIN SELECT RAISE(ABORT, 'driver_reports is append-only'); END;
CREATE TRIGGER driver_reports_no_delete BEFORE DELETE ON driver_reports BEGIN SELECT RAISE(ABORT, 'driver_reports is append-only'); END;
