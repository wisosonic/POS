-- Branch fulfilment of online orders (P9b, docs/22). `online_orders.status` stays 'placed' or 'cancelled' (SQLite cannot change a CHECK in place and the
-- order has children): it means "still alive or not". The progress of a live order is `stage`, moved along by what the branch reports, and the state a
-- person sees is: cancelled when status is cancelled, else the stage.
ALTER TABLE online_orders ADD COLUMN stage TEXT NOT NULL DEFAULT 'placed';       -- placed | accepted | ready | out_for_delivery | delivered | failed
ALTER TABLE online_orders ADD COLUMN cancelled_by TEXT;                          -- customer | shop (when status is cancelled)
ALTER TABLE online_orders ADD COLUMN final_total_lbp INTEGER;                     -- what to collect once the shop has packed it (after any missing items)
ALTER TABLE online_orders ADD COLUMN picked_json TEXT;                            -- the lines the shop packed: [{productId, qtyMilli, lineTotalLbp}]
ALTER TABLE online_orders ADD COLUMN sale_ref INTEGER;                            -- the branch's receipt number once it was delivered and paid
CREATE INDEX ix_online_orders_stage ON online_orders (branch_id, stage);
-- which branch event moved an order, so a repeated batch changes nothing
ALTER TABLE online_order_events ADD COLUMN branch_event_id INTEGER;
CREATE UNIQUE INDEX ux_online_order_events_branch ON online_order_events (order_id, branch_event_id) WHERE branch_event_id IS NOT NULL;

-- Mirror of what a branch records.
CREATE TABLE order_fulfilment (
  branch_id INTEGER NOT NULL,
  id INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  detail TEXT,
  user_id INTEGER,
  created_at TEXT NOT NULL,
  hq_received_at TEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
);
CREATE INDEX ix_order_fulfilment_order ON order_fulfilment (branch_id, order_id);
CREATE INDEX ix_order_fulfilment_branch_created_at ON order_fulfilment (branch_id, created_at);
