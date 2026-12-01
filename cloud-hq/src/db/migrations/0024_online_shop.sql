-- The online shop at HQ (docs/22-marketplace.md, P9a). HQ-only tables: nothing here goes down to a branch or comes up from one.

-- The one marketplace program that may call HQ's narrow API. At most one row (id = 1); the token is stored only as a hash.
CREATE TABLE market_link (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  token_hash       TEXT,
  enrol_hash       TEXT,
  enrol_expires_at TEXT,
  enrolled_at      TEXT,
  last_seen_at     TEXT
);
INSERT INTO market_link (id) VALUES (1);

-- A named delivery area: which sale branch serves it, what delivery costs (whole LBP) and the smallest order it takes.
CREATE TABLE delivery_zones (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  branch_id     INTEGER NOT NULL REFERENCES branches (id),
  fee_lbp       INTEGER NOT NULL DEFAULT 0 CHECK (fee_lbp >= 0),
  min_order_lbp INTEGER NOT NULL DEFAULT 0 CHECK (min_order_lbp >= 0),
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_delivery_zones_name ON delivery_zones (lower(name));

-- An order placed on the online shop. NOT a sale: it touches no register and no customer balance (settlement comes with P9b/P9c).
-- The customer's details are copied here as they were when the order was placed.
CREATE TABLE online_orders (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key    TEXT NOT NULL UNIQUE,
  market_customer_id INTEGER NOT NULL,
  customer_name      TEXT NOT NULL,
  phone              TEXT NOT NULL,
  phone_key          TEXT,
  zone_id            INTEGER NOT NULL REFERENCES delivery_zones (id),
  zone_name          TEXT NOT NULL,
  branch_id          INTEGER NOT NULL REFERENCES branches (id),
  address            TEXT NOT NULL,
  note               TEXT,
  status             TEXT NOT NULL CHECK (status IN ('placed', 'cancelled')),
  rate_lbp_per_usd   INTEGER NOT NULL,
  rounding_lbp       INTEGER NOT NULL,
  subtotal_lbp       INTEGER NOT NULL CHECK (subtotal_lbp >= 0),
  fee_lbp            INTEGER NOT NULL CHECK (fee_lbp >= 0),
  total_lbp          INTEGER NOT NULL CHECK (total_lbp >= 0),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX ix_online_orders_customer ON online_orders (market_customer_id, id);
CREATE INDEX ix_online_orders_branch_status ON online_orders (branch_id, status);

CREATE TABLE online_order_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id       INTEGER NOT NULL REFERENCES online_orders (id),
  product_id     INTEGER NOT NULL REFERENCES products (id),
  name           TEXT NOT NULL,
  qty_milli      INTEGER NOT NULL CHECK (qty_milli > 0),
  price_minor    INTEGER NOT NULL CHECK (price_minor >= 0),
  currency       TEXT NOT NULL CHECK (currency IN ('USD', 'LBP')),
  line_total_lbp INTEGER NOT NULL CHECK (line_total_lbp >= 0)
);
CREATE INDEX ix_online_order_items_order ON online_order_items (order_id);
CREATE INDEX ix_online_order_items_product ON online_order_items (product_id);

-- What happened to an order, append-only (the order's own status is the latest of these).
CREATE TABLE online_order_events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES online_orders (id),
  type     TEXT NOT NULL,
  actor    TEXT NOT NULL,
  at       TEXT NOT NULL
);
CREATE INDEX ix_online_order_events_order ON online_order_events (order_id);
CREATE TRIGGER online_order_events_no_update BEFORE UPDATE ON online_order_events BEGIN SELECT RAISE(ABORT, 'online_order_events is append-only'); END;
CREATE TRIGGER online_order_events_no_delete BEFORE DELETE ON online_order_events BEGIN SELECT RAISE(ABORT, 'online_order_events is append-only'); END;
-- An order's lines are what the customer agreed to: they never change.
CREATE TRIGGER online_order_items_no_update BEFORE UPDATE ON online_order_items BEGIN SELECT RAISE(ABORT, 'online_order_items is append-only'); END;
CREATE TRIGGER online_order_items_no_delete BEFORE DELETE ON online_order_items BEGIN SELECT RAISE(ABORT, 'online_order_items is append-only'); END;
