-- Online orders at the branch (P9b, docs/22). HQ places an order and sends it down to the shop that serves the customer's area (online_orders and
-- online_order_items: HQ's id is the id here, only ever filled from HQ). The shop owns what happens next and records it in order_fulfilment, append-only
-- and sent up like any fact: accepted, ready (packed: the quantities picked, in `detail`), dispatched (stock leaves the shelf), delivered (the cash sale it
-- became) or failed (stock goes back), or rejected. Each step can happen once per order, so stock cannot leave or come back twice.
CREATE TABLE online_orders (
  id               INTEGER PRIMARY KEY,
  customer_name    TEXT NOT NULL,
  phone            TEXT NOT NULL,
  zone_name        TEXT NOT NULL,
  address          TEXT NOT NULL,
  note             TEXT,
  rate_lbp_per_usd INTEGER NOT NULL,
  rounding_lbp     INTEGER NOT NULL,
  subtotal_lbp     INTEGER NOT NULL,
  fee_lbp          INTEGER NOT NULL,
  total_lbp        INTEGER NOT NULL,
  status           TEXT NOT NULL,    -- placed | cancelled (the customer's own cancel, before the shop accepted)
  created_at       TEXT NOT NULL
);
CREATE TABLE online_order_items (
  id             INTEGER PRIMARY KEY,
  order_id       INTEGER NOT NULL,
  product_id     INTEGER NOT NULL,
  name           TEXT NOT NULL,
  qty_milli      INTEGER NOT NULL,
  price_minor    INTEGER NOT NULL,   -- the price the customer was quoted, in the product's own currency (locked)
  currency       TEXT NOT NULL,
  line_total_lbp INTEGER NOT NULL
);
CREATE INDEX ix_online_order_items_order ON online_order_items (order_id);

CREATE TABLE order_fulfilment (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL,       -- HQ's order id (no foreign key: HQ owns the order row and may send it again)
  type       TEXT NOT NULL CHECK (type IN ('accepted', 'ready', 'dispatched', 'delivered', 'failed', 'rejected')),
  detail     TEXT,                   -- JSON: ready = the lines and total; delivered = the sale; failed and rejected = the reason
  user_id    INTEGER REFERENCES users (id),
  created_at TEXT NOT NULL,
  UNIQUE (order_id, type)
);
CREATE INDEX ix_order_fulfilment_order ON order_fulfilment (order_id);
CREATE TRIGGER order_fulfilment_no_update BEFORE UPDATE ON order_fulfilment BEGIN SELECT RAISE(ABORT, 'order_fulfilment is append-only'); END;
CREATE TRIGGER order_fulfilment_no_delete BEFORE DELETE ON order_fulfilment BEGIN SELECT RAISE(ABORT, 'order_fulfilment is append-only'); END;

CREATE TRIGGER sync_order_fulfilment_ai AFTER INSERT ON order_fulfilment WHEN (SELECT capture FROM sync_control WHERE id = 1) = 1
BEGIN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('order_fulfilment', NEW.id, 'u'); END;
CREATE TRIGGER sync_order_fulfilment_au AFTER UPDATE ON order_fulfilment WHEN (SELECT capture FROM sync_control WHERE id = 1) = 1
BEGIN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('order_fulfilment', NEW.id, 'u'); END;
CREATE TRIGGER sync_order_fulfilment_ad AFTER DELETE ON order_fulfilment WHEN (SELECT capture FROM sync_control WHERE id = 1) = 1
BEGIN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('order_fulfilment', OLD.id, 'd'); END;
