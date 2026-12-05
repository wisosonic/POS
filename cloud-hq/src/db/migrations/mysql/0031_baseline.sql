-- The MySQL / MariaDB baseline: everything SQLite migrations 0001 to 0031 build, in one file (docs/25-database-engines.md).
-- Made by scripts/gen-schema.mjs from the SQLite migrations; migrations after 0031 are written by hand for each engine.

CREATE TABLE branches (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  active BIGINT NOT NULL DEFAULT 1,
  token_hash VARCHAR(255),
  enrol_hash VARCHAR(255),
  enrol_expires_at LONGTEXT,
  enrolled_at LONGTEXT,
  last_seen_at LONGTEXT,
  created_at LONGTEXT NOT NULL,
  kind LONGTEXT NOT NULL DEFAULT ('sale'),
  down_cursor BIGINT NOT NULL DEFAULT 0,
  down_cursor_at LONGTEXT,
  app_version LONGTEXT,
  sync_protocol BIGINT,
  version_at LONGTEXT,
  instance_id LONGTEXT,
  restore_state LONGTEXT,
  restore_at LONGTEXT,
  CHECK (CHAR_LENGTH(code) BETWEEN 1 AND 8),
  CHECK (active IN (0, 1)),
  CHECK (kind IN ('sale', 'stock')),
  CHECK (restore_state IS NULL OR restore_state IN ('needed', 'pending', 'running'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hq_audit (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  action LONGTEXT NOT NULL,
  entity LONGTEXT NOT NULL,
  entity_id LONGTEXT,
  detail_json LONGTEXT,
  created_at LONGTEXT NOT NULL,
  actor LONGTEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sales (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  ref BIGINT NOT NULL,
  session_id BIGINT,
  user_id BIGINT,
  customer_id BIGINT NOT NULL,
  warehouse_id BIGINT NOT NULL,
  rate_lbp_per_usd BIGINT NOT NULL,
  subtotal_lbp BIGINT NOT NULL,
  discount_lbp BIGINT NOT NULL,
  shipping_lbp BIGINT NOT NULL,
  rounding_lbp BIGINT NOT NULL,
  total_lbp BIGINT NOT NULL,
  paid_lbp BIGINT NOT NULL,
  change_lbp BIGINT NOT NULL,
  rest_lbp BIGINT NOT NULL,
  profit_lbp BIGINT NOT NULL,
  status LONGTEXT NOT NULL,
  notes LONGTEXT NOT NULL,
  client_sale_id LONGTEXT,
  idempotency_key LONGTEXT,
  legacy_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id),
  UNIQUE (branch_id, ref)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sale_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  sale_id BIGINT NOT NULL,
  product_id BIGINT,
  name_snap LONGTEXT NOT NULL,
  receipt_name_snap LONGTEXT,
  barcode_snap LONGTEXT NOT NULL,
  brand_snap LONGTEXT NOT NULL,
  unit_snap LONGTEXT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_price_lbp BIGINT NOT NULL,
  unit_cost_lbp BIGINT NOT NULL,
  line_total_lbp BIGINT NOT NULL,
  legacy_id BIGINT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payments (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  sale_id BIGINT,
  customer_payment_id BIGINT,
  method LONGTEXT NOT NULL,
  currency LONGTEXT NOT NULL,
  amount BIGINT NOT NULL,
  rate_snap BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stock_movements (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  warehouse_id BIGINT NOT NULL,
  qty_milli_delta BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  ref_type LONGTEXT,
  ref_id BIGINT,
  user_id BIGINT,
  note LONGTEXT,
  created_at LONGTEXT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE exchange_rates (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  rate_lbp_per_usd BIGINT NOT NULL,
  effective_from VARCHAR(255) NOT NULL,
  created_at LONGTEXT NOT NULL,
  CHECK (rate_lbp_per_usd > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE change_log (
  seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tbl LONGTEXT NOT NULL,
  pk BIGINT NOT NULL,
  op LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  branch_id BIGINT,
  CHECK (op IN ('u', 'd'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE categories (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE brands (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE units (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  fractional BIGINT NOT NULL DEFAULT 0,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  CHECK (fractional IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE suppliers (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  address LONGTEXT,
  phone LONGTEXT,
  email LONGTEXT,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE products (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  receipt_name LONGTEXT,
  receipt_name_manual BIGINT NOT NULL DEFAULT 0,
  barcode VARCHAR(255) NOT NULL DEFAULT '',
  cost_minor BIGINT NOT NULL DEFAULT 0,
  price_minor BIGINT NOT NULL DEFAULT 0,
  currency LONGTEXT NOT NULL DEFAULT ('LBP'),
  category_id BIGINT,
  brand_id BIGINT,
  unit_id BIGINT,
  supplier_id BIGINT,
  stock_alert_milli BIGINT,
  expiry_date LONGTEXT,
  active BIGINT NOT NULL DEFAULT 1,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  image_path LONGTEXT,
  CHECK (receipt_name_manual IN (0, 1)),
  CHECK (cost_minor >= 0),
  CHECK (price_minor >= 0),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (stock_alert_milli IS NULL OR stock_alert_milli >= 0),
  CHECK (active IN (0, 1)),
  FOREIGN KEY (supplier_id) REFERENCES suppliers (id),
  FOREIGN KEY (unit_id) REFERENCES units (id),
  FOREIGN KEY (brand_id) REFERENCES brands (id),
  FOREIGN KEY (category_id) REFERENCES categories (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE branch_prices (
  branch_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  price_minor BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, product_id),
  CHECK (price_minor >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hq_context (
  id BIGINT NOT NULL PRIMARY KEY,
  actor LONGTEXT,
  CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE returns (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  ref BIGINT NOT NULL,
  sale_id BIGINT NOT NULL,
  session_id BIGINT,
  user_id BIGINT,
  reason LONGTEXT NOT NULL,
  refund_lbp BIGINT NOT NULL,
  balance_reduced_lbp BIGINT NOT NULL,
  refund_method LONGTEXT,
  refund_currency LONGTEXT,
  refund_amount BIGINT,
  idempotency_key LONGTEXT,
  legacy_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id),
  UNIQUE (branch_id, ref)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE return_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  return_id BIGINT NOT NULL,
  sale_item_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  amount_lbp BIGINT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customer_payments (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  session_id BIGINT,
  user_id BIGINT,
  amount_lbp BIGINT NOT NULL,
  idempotency_key LONGTEXT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE register_sessions (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  terminal_id LONGTEXT NOT NULL,
  opened_by BIGINT,
  opened_at VARCHAR(255) NOT NULL,
  closed_by BIGINT,
  closed_at LONGTEXT,
  status LONGTEXT NOT NULL,
  legacy_id BIGINT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE register_balances (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  session_id BIGINT NOT NULL,
  method VARCHAR(187) NOT NULL,
  currency VARCHAR(187) NOT NULL,
  opening BIGINT NOT NULL,
  expected BIGINT NOT NULL,
  counted BIGINT,
  variance BIGINT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE register_movements (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  session_id BIGINT NOT NULL,
  type LONGTEXT NOT NULL,
  from_method LONGTEXT,
  from_currency LONGTEXT,
  to_method LONGTEXT,
  to_currency LONGTEXT,
  amount BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expenses (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  category_id BIGINT,
  session_id BIGINT,
  title LONGTEXT NOT NULL,
  reference LONGTEXT NOT NULL,
  note LONGTEXT,
  amount_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  legacy_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expense_categories (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  name LONGTEXT NOT NULL,
  legacy_id BIGINT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchases (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  ref BIGINT NOT NULL,
  supplier_id BIGINT,
  warehouse_id BIGINT NOT NULL,
  status LONGTEXT NOT NULL,
  currency LONGTEXT NOT NULL,
  total_minor BIGINT NOT NULL,
  paid_minor BIGINT NOT NULL,
  payment_type LONGTEXT,
  idempotency_key LONGTEXT,
  legacy_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  received_at LONGTEXT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id),
  UNIQUE (branch_id, ref)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchase_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  purchase_id BIGINT NOT NULL,
  product_id BIGINT,
  name_snap LONGTEXT NOT NULL,
  qty_milli BIGINT NOT NULL,
  cost_minor BIGINT NOT NULL,
  received_milli BIGINT NOT NULL,
  legacy_id BIGINT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchase_payments (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  purchase_id BIGINT NOT NULL,
  amount_minor BIGINT NOT NULL,
  note LONGTEXT,
  user_id BIGINT,
  idempotency_key LONGTEXT,
  created_at LONGTEXT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE wallet_entries (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  method LONGTEXT NOT NULL,
  currency LONGTEXT NOT NULL,
  amount BIGINT NOT NULL,
  kind LONGTEXT NOT NULL,
  ref_type LONGTEXT,
  ref_id BIGINT,
  session_id BIGINT,
  user_id BIGINT,
  reason LONGTEXT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE wallet_counts (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  method LONGTEXT NOT NULL,
  currency LONGTEXT NOT NULL,
  counted BIGINT NOT NULL,
  expected BIGINT,
  variance BIGINT,
  entry_mark BIGINT NOT NULL,
  purpose LONGTEXT NOT NULL,
  note LONGTEXT,
  counted_by BIGINT NOT NULL,
  counted_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE service_sales (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  category_id BIGINT,
  customer_id BIGINT,
  user_id BIGINT,
  reference LONGTEXT NOT NULL,
  note LONGTEXT,
  cost_minor BIGINT NOT NULL,
  fee_minor BIGINT NOT NULL,
  profit_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  legacy_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  session_id BIGINT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE service_categories (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  name LONGTEXT NOT NULL,
  legacy_id BIGINT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE reconciliations (
  branch_id BIGINT NOT NULL,
  day VARCHAR(255) NOT NULL,
  status LONGTEXT NOT NULL,
  checked_at LONGTEXT NOT NULL,
  diff_json LONGTEXT,
  PRIMARY KEY (branch_id, day),
  CHECK (status IN ('ok', 'mismatch')),
  FOREIGN KEY (branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE shipments (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  to_branch_id BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  note LONGTEXT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE shipment_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  shipment_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_cost BIGINT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE receipts (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  incoming_id BIGINT NOT NULL,
  from_branch_id BIGINT NOT NULL,
  user_id BIGINT,
  note LONGTEXT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE receipt_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  receipt_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_expected_milli BIGINT NOT NULL,
  qty_counted_milli BIGINT NOT NULL,
  reason LONGTEXT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE incoming_shipments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  from_branch_id BIGINT NOT NULL,
  to_branch_id BIGINT NOT NULL,
  shipment_id BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  note LONGTEXT,
  shipped_at LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  UNIQUE (from_branch_id, shipment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE incoming_shipment_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  incoming_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_cost BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE branch_directory (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code LONGTEXT NOT NULL,
  name LONGTEXT NOT NULL,
  kind LONGTEXT NOT NULL,
  active BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stock_requests (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  note LONGTEXT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stock_request_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  request_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pick_results (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  pick_list_id BIGINT NOT NULL,
  shipment_id BIGINT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pick_result_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  result_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_asked_milli BIGINT NOT NULL,
  qty_shipped_milli BIGINT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE supply_routes (
  sale_branch_id BIGINT NOT NULL,
  stock_branch_id BIGINT NOT NULL,
  "rank" BIGINT NOT NULL,
  PRIMARY KEY (sale_branch_id, stock_branch_id),
  UNIQUE (sale_branch_id, "rank"),
  CHECK ("rank" >= 1),
  FOREIGN KEY (stock_branch_id) REFERENCES branches (id),
  FOREIGN KEY (sale_branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pick_lists (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  for_branch_id BIGINT NOT NULL,
  stock_branch_id BIGINT NOT NULL,
  request_id BIGINT NOT NULL,
  status VARCHAR(255) NOT NULL,
  note LONGTEXT,
  opened_at LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  CHECK (status IN ('open', 'answered'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pick_list_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  pick_list_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE request_status (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  for_branch_id BIGINT NOT NULL,
  request_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  wanted_milli BIGINT NOT NULL,
  shipped_milli BIGINT NOT NULL,
  unavailable_milli BIGINT NOT NULL,
  status LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  UNIQUE (for_branch_id, request_id, product_id),
  CHECK (status IN ('waiting', 'picking', 'done'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchase_orders (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  supplier_id BIGINT,
  currency LONGTEXT NOT NULL,
  status LONGTEXT NOT NULL,
  note LONGTEXT,
  created_at LONGTEXT NOT NULL,
  ordered_at LONGTEXT,
  closed_at LONGTEXT,
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (status IN ('draft', 'ordered', 'closed', 'cancelled')),
  FOREIGN KEY (supplier_id) REFERENCES suppliers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchase_order_lines (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  stock_branch_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_cost_minor BIGINT NOT NULL,
  UNIQUE (order_id, stock_branch_id, product_id),
  CHECK (qty_milli > 0),
  CHECK (unit_cost_minor >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (stock_branch_id) REFERENCES branches (id),
  FOREIGN KEY (order_id) REFERENCES purchase_orders (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE supplier_payments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  amount_minor BIGINT NOT NULL,
  note LONGTEXT,
  idempotency_key VARCHAR(255) UNIQUE,
  created_at LONGTEXT NOT NULL,
  CHECK (amount_minor > 0),
  FOREIGN KEY (order_id) REFERENCES purchase_orders (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE po_receipts (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  delivery_id BIGINT NOT NULL,
  note LONGTEXT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE po_receipt_items (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  receipt_id BIGINT NOT NULL,
  item_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expected_deliveries (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  stock_branch_id BIGINT NOT NULL,
  supplier_id BIGINT,
  currency LONGTEXT NOT NULL,
  status VARCHAR(255) NOT NULL,
  note LONGTEXT,
  ordered_at LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  UNIQUE (order_id, stock_branch_id),
  CHECK (status IN ('open', 'closed', 'cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expected_delivery_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  delivery_id BIGINT NOT NULL,
  line_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_cost_minor BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customers (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  name LONGTEXT NOT NULL,
  phone LONGTEXT,
  address LONGTEXT,
  email LONGTEXT,
  balance_lbp BIGINT NOT NULL,
  is_walk_in BIGINT NOT NULL,
  legacy_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  deleted_at LONGTEXT,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customer_keys (
  branch_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  phone_key VARCHAR(255) NOT NULL,
  PRIMARY KEY (branch_id, customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE chain_payments (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  customer_payment_id BIGINT NOT NULL,
  phone_key LONGTEXT NOT NULL,
  amount_lbp BIGINT NOT NULL,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payment_order_results (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  order_id BIGINT NOT NULL,
  applied_lbp BIGINT NOT NULL,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE chain_payment_state (
  branch_id BIGINT NOT NULL,
  chain_payment_id BIGINT NOT NULL,
  phone_key LONGTEXT NOT NULL,
  unplaced_lbp BIGINT NOT NULL,
  PRIMARY KEY (branch_id, chain_payment_id),
  CHECK (unplaced_lbp >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payment_orders (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  sale_id BIGINT NOT NULL,
  amount_lbp BIGINT NOT NULL,
  from_branch_id BIGINT NOT NULL,
  chain_payment_id BIGINT NOT NULL,
  to_branch_id BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customer_chain (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  branch_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  others_lbp BIGINT NOT NULL,
  UNIQUE (branch_id, customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payment_order_settled (
  order_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE employees (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  active BIGINT NOT NULL DEFAULT 1,
  pin_hash LONGTEXT,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  CHECK (active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE employee_branches (
  employee_id BIGINT NOT NULL,
  branch_id BIGINT NOT NULL,
  PRIMARY KEY (employee_id, branch_id),
  FOREIGN KEY (branch_id) REFERENCES branches (id),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE attendance_punches (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  employee_id BIGINT NOT NULL,
  kind LONGTEXT NOT NULL,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE attendance_adjustments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT NOT NULL,
  action LONGTEXT NOT NULL,
  kind LONGTEXT,
  at LONGTEXT,
  branch_id BIGINT,
  punch_id BIGINT,
  reason LONGTEXT NOT NULL,
  actor LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (action IN ('add', 'cancel')),
  CHECK (kind IN ('in', 'out')),
  CHECK ((action = 'add' AND kind IS NOT NULL AND at IS NOT NULL AND branch_id IS NOT NULL) OR (action = 'cancel' AND branch_id IS NOT NULL AND punch_id IS NOT NULL)),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pay_profiles (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT NOT NULL,
  effective_from VARCHAR(255) NOT NULL,
  type LONGTEXT NOT NULL,
  base_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  overtime_after_minutes BIGINT,
  overtime_bp BIGINT NOT NULL,
  standard_day_minutes BIGINT NOT NULL,
  work_days_per_month BIGINT NOT NULL,
  daily_min_minutes BIGINT NOT NULL,
  rule_codes LONGTEXT NOT NULL DEFAULT (''),
  actor LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (type IN ('monthly', 'daily', 'hourly')),
  CHECK (base_minor >= 0),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (overtime_after_minutes IS NULL OR overtime_after_minutes >= 0),
  CHECK (overtime_bp >= 0),
  CHECK (standard_day_minutes >= 1),
  CHECK (work_days_per_month >= 1),
  CHECK (daily_min_minutes >= 0),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payroll_rules (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) NOT NULL,
  name LONGTEXT NOT NULL,
  kind LONGTEXT NOT NULL,
  side LONGTEXT NOT NULL,
  base LONGTEXT NOT NULL,
  reduces_tax BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  rate_bp BIGINT NOT NULL,
  cap_base_minor BIGINT,
  effective_from VARCHAR(255) NOT NULL,
  actor LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (kind IN ('percent', 'brackets')),
  CHECK (side IN ('employee', 'employer')),
  CHECK (base IN ('gross', 'taxable')),
  CHECK (reduces_tax IN (0, 1)),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (rate_bp >= 0),
  CHECK (cap_base_minor IS NULL OR cap_base_minor >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payroll_rule_brackets (
  rule_id BIGINT NOT NULL,
  from_minor BIGINT NOT NULL,
  rate_bp BIGINT NOT NULL,
  PRIMARY KEY (rule_id, from_minor),
  CHECK (from_minor >= 0),
  CHECK (rate_bp >= 0),
  FOREIGN KEY (rule_id) REFERENCES payroll_rules (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE loans (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT NOT NULL,
  principal_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  installment_minor BIGINT NOT NULL,
  note LONGTEXT,
  actor LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (principal_minor > 0),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (installment_minor > 0),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payroll_runs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  from_day LONGTEXT NOT NULL,
  to_day LONGTEXT NOT NULL,
  status LONGTEXT NOT NULL,
  note LONGTEXT,
  rate_lbp_per_usd BIGINT,
  warnings_json LONGTEXT,
  actor LONGTEXT,
  created_at LONGTEXT NOT NULL,
  calculated_at LONGTEXT,
  approved_at LONGTEXT,
  paid_at LONGTEXT,
  locked_at LONGTEXT,
  CHECK (status IN ('draft', 'calculated', 'approved', 'paid', 'locked')),
  CHECK (from_day <= to_day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payroll_inputs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  employee_id BIGINT NOT NULL,
  kind LONGTEXT NOT NULL,
  label LONGTEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  CHECK (kind IN ('earning', 'deduction')),
  CHECK (amount_minor > 0),
  FOREIGN KEY (employee_id) REFERENCES employees (id),
  FOREIGN KEY (run_id) REFERENCES payroll_runs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payslips (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  employee_id BIGINT NOT NULL,
  employee_code LONGTEXT NOT NULL,
  employee_name LONGTEXT NOT NULL,
  currency LONGTEXT NOT NULL,
  days_worked BIGINT NOT NULL,
  regular_minutes BIGINT NOT NULL,
  overtime_minutes BIGINT NOT NULL,
  gross_minor BIGINT NOT NULL,
  deductions_minor BIGINT NOT NULL,
  net_minor BIGINT NOT NULL,
  employer_cost_minor BIGINT NOT NULL,
  profile_json LONGTEXT NOT NULL,
  rules_json LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  UNIQUE (run_id, employee_id),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (net_minor = gross_minor - deductions_minor),
  FOREIGN KEY (employee_id) REFERENCES employees (id),
  FOREIGN KEY (run_id) REFERENCES payroll_runs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payslip_lines (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  payslip_id BIGINT NOT NULL,
  side LONGTEXT NOT NULL,
  code LONGTEXT NOT NULL,
  label LONGTEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  position BIGINT NOT NULL,
  CHECK (side IN ('earning', 'deduction', 'employer')),
  FOREIGN KEY (payslip_id) REFERENCES payslips (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE loan_repayments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  loan_id BIGINT NOT NULL,
  payslip_id BIGINT NOT NULL,
  amount_minor BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  CHECK (amount_minor > 0),
  FOREIGN KEY (payslip_id) REFERENCES payslips (id),
  FOREIGN KEY (loan_id) REFERENCES loans (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE shift_templates (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL UNIQUE,
  start_minute BIGINT NOT NULL,
  length_minutes BIGINT NOT NULL,
  grace_minutes BIGINT NOT NULL DEFAULT 5,
  active BIGINT NOT NULL DEFAULT 1,
  created_at LONGTEXT NOT NULL,
  CHECK (start_minute BETWEEN 0 AND 1439),
  CHECK (length_minutes BETWEEN 1 AND 1440),
  CHECK (grace_minutes >= 0),
  CHECK (active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE rosters (
  employee_id BIGINT NOT NULL,
  day VARCHAR(255) NOT NULL,
  shift_id BIGINT NOT NULL,
  branch_id BIGINT NOT NULL,
  PRIMARY KEY (employee_id, day),
  FOREIGN KEY (branch_id) REFERENCES branches (id),
  FOREIGN KEY (shift_id) REFERENCES shift_templates (id),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE holidays (
  day VARCHAR(255) PRIMARY KEY,
  name LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE leave_types (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  paid BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  CHECK (paid IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE leave_requests (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT NOT NULL,
  type_id BIGINT NOT NULL,
  from_day VARCHAR(255) NOT NULL,
  to_day LONGTEXT NOT NULL,
  status LONGTEXT NOT NULL,
  reason LONGTEXT,
  decided_by LONGTEXT,
  decided_at LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  CHECK (from_day <= to_day),
  FOREIGN KEY (type_id) REFERENCES leave_types (id),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hq_users (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  role LONGTEXT NOT NULL,
  password_hash LONGTEXT NOT NULL,
  active BIGINT NOT NULL DEFAULT 1,
  must_reset_password BIGINT NOT NULL DEFAULT 0,
  failed_attempts BIGINT NOT NULL DEFAULT 0,
  locked_until LONGTEXT,
  last_login_at LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (username = lower(username)),
  CHECK (role IN ('admin', 'catalog', 'viewer', 'hr', 'payroll', 'employee')),
  CHECK (active IN (0, 1)),
  CHECK (must_reset_password IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hq_sessions (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  user_id BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  expires_at LONGTEXT NOT NULL,
  revoked_at LONGTEXT,
  FOREIGN KEY (user_id) REFERENCES hq_users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE employee_accounts (
  employee_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE,
  FOREIGN KEY (user_id) REFERENCES hq_users (id),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE print_tokens (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  payslip_id BIGINT NOT NULL,
  lang LONGTEXT NOT NULL,
  actor LONGTEXT,
  expires_at LONGTEXT NOT NULL,
  used_at LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (lang IN ('en', 'ar')),
  FOREIGN KEY (payslip_id) REFERENCES payslips (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE branch_status (
  branch_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reported_at LONGTEXT NOT NULL,
  body LONGTEXT NOT NULL,
  FOREIGN KEY (branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE market_link (
  id BIGINT NOT NULL PRIMARY KEY,
  token_hash LONGTEXT,
  enrol_hash LONGTEXT,
  enrol_expires_at LONGTEXT,
  enrolled_at LONGTEXT,
  last_seen_at LONGTEXT,
  CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE delivery_zones (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  branch_id BIGINT NOT NULL,
  fee_lbp BIGINT NOT NULL DEFAULT 0,
  min_order_lbp BIGINT NOT NULL DEFAULT 0,
  active BIGINT NOT NULL DEFAULT 1,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  CHECK (fee_lbp >= 0),
  CHECK (min_order_lbp >= 0),
  CHECK (active IN (0, 1)),
  FOREIGN KEY (branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE online_orders (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  idempotency_key VARCHAR(255) NOT NULL UNIQUE,
  market_customer_id BIGINT NOT NULL,
  customer_name LONGTEXT NOT NULL,
  phone LONGTEXT NOT NULL,
  phone_key VARCHAR(255),
  zone_id BIGINT NOT NULL,
  zone_name LONGTEXT NOT NULL,
  branch_id BIGINT NOT NULL,
  address LONGTEXT NOT NULL,
  note LONGTEXT,
  status VARCHAR(255) NOT NULL,
  rate_lbp_per_usd BIGINT NOT NULL,
  rounding_lbp BIGINT NOT NULL,
  subtotal_lbp BIGINT NOT NULL,
  fee_lbp BIGINT NOT NULL,
  total_lbp BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  stage VARCHAR(255) NOT NULL DEFAULT 'placed',
  cancelled_by LONGTEXT,
  final_total_lbp BIGINT,
  picked_json LONGTEXT,
  sale_ref BIGINT,
  driver_id BIGINT,
  run_id BIGINT,
  cash_counted_lbp BIGINT,
  cash_variance_lbp BIGINT,
  CHECK (status IN ('placed', 'cancelled')),
  CHECK (subtotal_lbp >= 0),
  CHECK (fee_lbp >= 0),
  CHECK (total_lbp >= 0),
  FOREIGN KEY (branch_id) REFERENCES branches (id),
  FOREIGN KEY (zone_id) REFERENCES delivery_zones (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE online_order_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  name LONGTEXT NOT NULL,
  qty_milli BIGINT NOT NULL,
  price_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  line_total_lbp BIGINT NOT NULL,
  CHECK (qty_milli > 0),
  CHECK (price_minor >= 0),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (line_total_lbp >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (order_id) REFERENCES online_orders (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE online_order_events (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  type LONGTEXT NOT NULL,
  actor LONGTEXT NOT NULL,
  at LONGTEXT NOT NULL,
  branch_event_id BIGINT,
  FOREIGN KEY (order_id) REFERENCES online_orders (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE order_fulfilment (
  branch_id BIGINT NOT NULL,
  id BIGINT NOT NULL,
  order_id BIGINT NOT NULL,
  type LONGTEXT NOT NULL,
  detail LONGTEXT,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  hq_received_at LONGTEXT NOT NULL,
  PRIMARY KEY (branch_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE drivers (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  branch_id BIGINT NOT NULL,
  active BIGINT NOT NULL DEFAULT 1,
  created_at LONGTEXT NOT NULL,
  CHECK (active IN (0, 1)),
  FOREIGN KEY (branch_id) REFERENCES branches (id),
  FOREIGN KEY (employee_id) REFERENCES employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE driver_reports (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL UNIQUE,
  driver_id BIGINT NOT NULL,
  outcome LONGTEXT NOT NULL,
  cash_lbp BIGINT NOT NULL,
  reason LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (outcome IN ('delivered', 'failed')),
  CHECK (cash_lbp >= 0),
  FOREIGN KEY (driver_id) REFERENCES drivers (id),
  FOREIGN KEY (order_id) REFERENCES online_orders (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE branch_requests (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  secret_hash VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  kind_wanted LONGTEXT NOT NULL,
  code_wanted LONGTEXT,
  note LONGTEXT,
  from_addr LONGTEXT,
  status VARCHAR(255) NOT NULL DEFAULT 'pending',
  created_at LONGTEXT NOT NULL,
  decided_at LONGTEXT,
  decided_by LONGTEXT,
  decline_reason LONGTEXT,
  branch_id BIGINT,
  CHECK (kind_wanted IN ('sale', 'stock')),
  CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  FOREIGN KEY (branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE alerts (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  "key" VARCHAR(255) NOT NULL,
  code LONGTEXT NOT NULL,
  branch_id BIGINT,
  label LONGTEXT NOT NULL,
  first_seen_at LONGTEXT NOT NULL,
  opened_at LONGTEXT,
  sent_at LONGTEXT,
  resolved_at VARCHAR(255),
  resolved_sent_at LONGTEXT,
  FOREIGN KEY (branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE users (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  role LONGTEXT NOT NULL,
  password_hash LONGTEXT NOT NULL,
  password_version BIGINT NOT NULL DEFAULT 1,
  must_reset_password BIGINT NOT NULL DEFAULT 1,
  active BIGINT NOT NULL DEFAULT 1,
  created_at LONGTEXT NOT NULL,
  CHECK (role IN ('manager', 'admin')),
  CHECK (must_reset_password IN (0, 1)),
  CHECK (active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE user_branches (
  user_id BIGINT NOT NULL,
  branch_id BIGINT NOT NULL,
  PRIMARY KEY (user_id, branch_id),
  FOREIGN KEY (branch_id) REFERENCES branches (id),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE alert_channel (
  id BIGINT NOT NULL PRIMARY KEY,
  url LONGTEXT NOT NULL,
  format LONGTEXT NOT NULL,
  updated_at LONGTEXT NOT NULL,
  CHECK (id = 1),
  CHECK (format IN ('json', 'text'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE UNIQUE INDEX ux_branches_token ON branches (token_hash);
CREATE UNIQUE INDEX ux_branches_enrol ON branches (enrol_hash);
CREATE INDEX ix_sales_branch_created ON sales (branch_id, created_at);
CREATE INDEX ix_sale_items_branch_sale ON sale_items (branch_id, sale_id);
CREATE INDEX ix_payments_branch_sale ON payments (branch_id, sale_id);
CREATE INDEX ix_stock_movements_branch_product ON stock_movements (branch_id, product_id);
CREATE INDEX ix_hq_exchange_rates_effective ON exchange_rates (effective_from);
CREATE INDEX ix_hq_products_barcode ON products (barcode);
CREATE INDEX ix_hq_products_category ON products (category_id);
CREATE INDEX ix_branch_prices_product ON branch_prices (product_id);
CREATE INDEX ix_returns_branch_created_at ON returns (branch_id, created_at);
CREATE INDEX ix_return_items_branch_return_id ON return_items (branch_id, return_id);
CREATE INDEX ix_customer_payments_branch_created_at ON customer_payments (branch_id, created_at);
CREATE INDEX ix_register_sessions_branch_opened_at ON register_sessions (branch_id, opened_at);
CREATE INDEX ix_register_balances_branch_session_id ON register_balances (branch_id, session_id);
CREATE INDEX ix_register_movements_branch_created_at ON register_movements (branch_id, created_at);
CREATE INDEX ix_expenses_branch_created_at ON expenses (branch_id, created_at);
CREATE INDEX ix_purchases_branch_created_at ON purchases (branch_id, created_at);
CREATE INDEX ix_purchase_items_branch_purchase_id ON purchase_items (branch_id, purchase_id);
CREATE INDEX ix_purchase_payments_branch_purchase_id ON purchase_payments (branch_id, purchase_id);
CREATE INDEX ix_wallet_entries_branch_created_at ON wallet_entries (branch_id, created_at);
CREATE INDEX ix_wallet_counts_branch_counted_at ON wallet_counts (branch_id, counted_at);
CREATE INDEX ix_service_sales_branch_created_at ON service_sales (branch_id, created_at);
CREATE INDEX ix_register_balances_bucket ON register_balances (branch_id, session_id, method, currency);
CREATE INDEX ix_reconciliations_day ON reconciliations (day);
CREATE INDEX ix_shipments_branch_created_at ON shipments (branch_id, created_at);
CREATE INDEX ix_shipment_items_branch_shipment_id ON shipment_items (branch_id, shipment_id);
CREATE INDEX ix_receipts_branch_created_at ON receipts (branch_id, created_at);
CREATE INDEX ix_receipt_items_branch_receipt_id ON receipt_items (branch_id, receipt_id);
CREATE UNIQUE INDEX ux_receipts_incoming ON receipts (branch_id, incoming_id);
CREATE INDEX ix_incoming_shipments_to ON incoming_shipments (to_branch_id);
CREATE INDEX ix_incoming_items_incoming ON incoming_shipment_items (incoming_id);
CREATE INDEX ix_stock_requests_branch_created_at ON stock_requests (branch_id, created_at);
CREATE INDEX ix_stock_request_items_branch_request_id ON stock_request_items (branch_id, request_id);
CREATE INDEX ix_pick_results_branch_created_at ON pick_results (branch_id, created_at);
CREATE INDEX ix_pick_result_items_branch_result_id ON pick_result_items (branch_id, result_id);
CREATE UNIQUE INDEX ux_pick_results_list ON pick_results (branch_id, pick_list_id);
CREATE INDEX ix_pick_lists_request ON pick_lists (for_branch_id, request_id);
CREATE INDEX ix_pick_lists_stock ON pick_lists (stock_branch_id, status);
CREATE INDEX ix_pick_list_items_list ON pick_list_items (pick_list_id);
CREATE INDEX ix_po_lines_order ON purchase_order_lines (order_id);
CREATE INDEX ix_po_receipts_branch_created_at ON po_receipts (branch_id, created_at);
CREATE INDEX ix_po_receipt_items_branch_receipt_id ON po_receipt_items (branch_id, receipt_id);
CREATE INDEX ix_expected_deliveries_branch ON expected_deliveries (stock_branch_id, status);
CREATE INDEX ix_expected_items_delivery ON expected_delivery_items (delivery_id);
CREATE INDEX ix_customers_branch_created_at ON customers (branch_id, created_at);
CREATE INDEX ix_customer_keys_phone ON customer_keys (phone_key);
CREATE INDEX ix_chain_payments_branch_created_at ON chain_payments (branch_id, created_at);
CREATE INDEX ix_payment_order_results_branch_created_at ON payment_order_results (branch_id, created_at);
CREATE INDEX ix_chain_payment_state_open ON chain_payment_state (unplaced_lbp);
CREATE INDEX ix_payment_orders_sale ON payment_orders (to_branch_id, sale_id);
CREATE INDEX ix_payment_orders_payment ON payment_orders (from_branch_id, chain_payment_id);
CREATE INDEX ix_attendance_punches_employee ON attendance_punches (employee_id, created_at);
CREATE INDEX ix_attendance_punches_branch_created_at ON attendance_punches (branch_id, created_at);
CREATE INDEX ix_attendance_adjustments_employee ON attendance_adjustments (employee_id);
CREATE INDEX ix_pay_profiles_employee ON pay_profiles (employee_id, effective_from);
CREATE INDEX ix_payroll_rules_code ON payroll_rules (code, effective_from);
CREATE INDEX ix_loans_employee ON loans (employee_id);
CREATE INDEX ix_payroll_inputs_run ON payroll_inputs (run_id);
CREATE INDEX ix_payslip_lines_slip ON payslip_lines (payslip_id);
CREATE INDEX ix_loan_repayments_loan ON loan_repayments (loan_id);
CREATE INDEX ix_rosters_day ON rosters (day);
CREATE INDEX ix_leave_requests_employee ON leave_requests (employee_id, from_day);
CREATE INDEX ix_hq_sessions_user ON hq_sessions (user_id);
CREATE UNIQUE INDEX ux_delivery_zones_name ON delivery_zones (name);
CREATE INDEX ix_online_orders_customer ON online_orders (market_customer_id, id);
CREATE INDEX ix_online_orders_branch_status ON online_orders (branch_id, status);
CREATE INDEX ix_online_order_items_order ON online_order_items (order_id);
CREATE INDEX ix_online_order_items_product ON online_order_items (product_id);
CREATE INDEX ix_online_order_events_order ON online_order_events (order_id);
CREATE INDEX ix_online_orders_stage ON online_orders (branch_id, stage);
CREATE UNIQUE INDEX ux_online_order_events_branch ON online_order_events (order_id, branch_event_id);
CREATE INDEX ix_order_fulfilment_order ON order_fulfilment (branch_id, order_id);
CREATE INDEX ix_order_fulfilment_branch_created_at ON order_fulfilment (branch_id, created_at);
CREATE INDEX ix_online_orders_driver ON online_orders (driver_id, stage);
CREATE INDEX ix_online_orders_phone_key ON online_orders (phone_key, stage);
CREATE INDEX branch_requests_status ON branch_requests (status, id);
CREATE INDEX ix_alerts_resolved ON alerts (resolved_at);
CREATE INDEX ix_user_branches_branch ON user_branches (branch_id);
CREATE TRIGGER ux_hq_products_barcode_active_ins BEFORE INSERT ON products FOR EACH ROW BEGIN IF NEW.barcode <> '' AND NEW.active = 1 AND EXISTS (SELECT 1 FROM products WHERE barcode = NEW.barcode AND (barcode <> '' AND active = 1)) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_hq_products_barcode_active'; END IF; END;
CREATE TRIGGER ux_hq_products_barcode_active_upd BEFORE UPDATE ON products FOR EACH ROW BEGIN IF NEW.barcode <> '' AND NEW.active = 1 AND EXISTS (SELECT 1 FROM products WHERE barcode = NEW.barcode AND (barcode <> '' AND active = 1) AND id <> NEW.id) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_hq_products_barcode_active'; END IF; END;
CREATE TRIGGER ux_alerts_unresolved_ins BEFORE INSERT ON alerts FOR EACH ROW BEGIN IF NEW.resolved_at IS NULL AND EXISTS (SELECT 1 FROM alerts WHERE "key" = NEW."key" AND (resolved_at IS NULL)) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_alerts_unresolved'; END IF; END;
CREATE TRIGGER ux_alerts_unresolved_upd BEFORE UPDATE ON alerts FOR EACH ROW BEGIN IF NEW.resolved_at IS NULL AND EXISTS (SELECT 1 FROM alerts WHERE "key" = NEW."key" AND (resolved_at IS NULL) AND id <> NEW.id) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_alerts_unresolved'; END IF; END;

CREATE TRIGGER hq_audit_no_update BEFORE UPDATE ON hq_audit FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'hq_audit is append-only'; END;
CREATE TRIGGER hq_audit_no_delete BEFORE DELETE ON hq_audit FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'hq_audit is append-only'; END;
CREATE TRIGGER change_log_no_update BEFORE UPDATE ON change_log FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'change_log is append-only'; END;
CREATE TRIGGER change_log_no_delete BEFORE DELETE ON change_log FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'change_log is append-only'; END;
CREATE TRIGGER supplier_payments_no_update BEFORE UPDATE ON supplier_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'supplier_payments is append-only'; END;
CREATE TRIGGER supplier_payments_no_delete BEFORE DELETE ON supplier_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'supplier_payments is append-only'; END;
CREATE TRIGGER attendance_adjustments_no_update BEFORE UPDATE ON attendance_adjustments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'attendance_adjustments is append-only'; END;
CREATE TRIGGER attendance_adjustments_no_delete BEFORE DELETE ON attendance_adjustments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'attendance_adjustments is append-only'; END;
CREATE TRIGGER pay_profiles_no_update BEFORE UPDATE ON pay_profiles FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pay_profiles is append-only'; END;
CREATE TRIGGER pay_profiles_no_delete BEFORE DELETE ON pay_profiles FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pay_profiles is append-only'; END;
CREATE TRIGGER payroll_rules_no_update BEFORE UPDATE ON payroll_rules FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payroll_rules is append-only'; END;
CREATE TRIGGER payroll_rules_no_delete BEFORE DELETE ON payroll_rules FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payroll_rules is append-only'; END;
CREATE TRIGGER payroll_rule_brackets_no_update BEFORE UPDATE ON payroll_rule_brackets FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payroll_rule_brackets is append-only'; END;
CREATE TRIGGER payroll_rule_brackets_no_delete BEFORE DELETE ON payroll_rule_brackets FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payroll_rule_brackets is append-only'; END;
CREATE TRIGGER loans_no_update BEFORE UPDATE ON loans FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'loans is append-only'; END;
CREATE TRIGGER loans_no_delete BEFORE DELETE ON loans FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'loans is append-only'; END;
CREATE TRIGGER loan_repayments_no_update BEFORE UPDATE ON loan_repayments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'loan_repayments is append-only'; END;
CREATE TRIGGER loan_repayments_no_delete BEFORE DELETE ON loan_repayments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'loan_repayments is append-only'; END;
CREATE TRIGGER payroll_runs_no_delete BEFORE DELETE ON payroll_runs FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a payroll run is never deleted'; END;
CREATE TRIGGER payroll_runs_forward_only BEFORE UPDATE ON payroll_runs FOR EACH ROW BEGIN IF (CASE NEW.status WHEN 'draft' THEN 1 WHEN 'calculated' THEN 2 WHEN 'approved' THEN 3 WHEN 'paid' THEN 4 ELSE 5 END) < (CASE OLD.status WHEN 'draft' THEN 1 WHEN 'calculated' THEN 2 WHEN 'approved' THEN 3 WHEN 'paid' THEN 4 ELSE 5 END) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a payroll run only moves forward'; END IF; END;
CREATE TRIGGER payroll_runs_locked_is_final BEFORE UPDATE ON payroll_runs FOR EACH ROW BEGIN IF OLD.status = 'locked' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a locked payroll run cannot change'; END IF; END;
CREATE TRIGGER payroll_runs_fixed_once_approved BEFORE UPDATE ON payroll_runs FOR EACH ROW BEGIN IF OLD.status IN ('approved', 'paid') AND (NEW.from_day <> OLD.from_day OR NEW.to_day <> OLD.to_day OR NOT (NEW.rate_lbp_per_usd <=> OLD.rate_lbp_per_usd) OR NOT (NEW.warnings_json <=> OLD.warnings_json) OR NOT (NEW.calculated_at <=> OLD.calculated_at)) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'an approved payroll run is fixed'; END IF; END;
CREATE TRIGGER payslips_frozen_i BEFORE INSERT ON payslips FOR EACH ROW BEGIN IF (SELECT status FROM payroll_runs WHERE id = NEW.run_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the payslips of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payslips_frozen_u BEFORE UPDATE ON payslips FOR EACH ROW BEGIN IF (SELECT status FROM payroll_runs WHERE id = OLD.run_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the payslips of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payslips_frozen_d BEFORE DELETE ON payslips FOR EACH ROW BEGIN IF (SELECT status FROM payroll_runs WHERE id = OLD.run_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the payslips of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payslip_lines_frozen_i BEFORE INSERT ON payslip_lines FOR EACH ROW BEGIN IF (SELECT r.status FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE s.id = NEW.payslip_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the payslips of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payslip_lines_frozen_u BEFORE UPDATE ON payslip_lines FOR EACH ROW BEGIN IF (SELECT r.status FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE s.id = OLD.payslip_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the payslips of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payslip_lines_frozen_d BEFORE DELETE ON payslip_lines FOR EACH ROW BEGIN IF (SELECT r.status FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE s.id = OLD.payslip_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the payslips of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payroll_inputs_frozen_i BEFORE INSERT ON payroll_inputs FOR EACH ROW BEGIN IF (SELECT status FROM payroll_runs WHERE id = NEW.run_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the inputs of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payroll_inputs_frozen_u BEFORE UPDATE ON payroll_inputs FOR EACH ROW BEGIN IF (SELECT status FROM payroll_runs WHERE id = OLD.run_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the inputs of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER payroll_inputs_frozen_d BEFORE DELETE ON payroll_inputs FOR EACH ROW BEGIN IF (SELECT status FROM payroll_runs WHERE id = OLD.run_id) IN ('approved', 'paid', 'locked') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the inputs of an approved payroll run cannot change'; END IF; END;
CREATE TRIGGER leave_requests_fixed BEFORE UPDATE ON leave_requests FOR EACH ROW BEGIN IF NEW.employee_id <> OLD.employee_id OR NEW.type_id <> OLD.type_id OR NEW.from_day <> OLD.from_day OR NEW.to_day <> OLD.to_day OR (OLD.status <> 'pending' AND NOT (OLD.status = 'approved' AND NEW.status = 'cancelled') AND NEW.status <> OLD.status) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a leave request is fixed once decided'; END IF; END;
CREATE TRIGGER leave_requests_no_delete BEFORE DELETE ON leave_requests FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a leave request is never deleted'; END;
CREATE TRIGGER online_order_events_no_update BEFORE UPDATE ON online_order_events FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'online_order_events is append-only'; END;
CREATE TRIGGER online_order_events_no_delete BEFORE DELETE ON online_order_events FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'online_order_events is append-only'; END;
CREATE TRIGGER online_order_items_no_update BEFORE UPDATE ON online_order_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'online_order_items is append-only'; END;
CREATE TRIGGER online_order_items_no_delete BEFORE DELETE ON online_order_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'online_order_items is append-only'; END;
CREATE TRIGGER driver_reports_no_update BEFORE UPDATE ON driver_reports FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'driver_reports is append-only'; END;
CREATE TRIGGER driver_reports_no_delete BEFORE DELETE ON driver_reports FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'driver_reports is append-only'; END;

INSERT INTO change_log (seq, tbl, pk, op, created_at, branch_id) VALUES (1, 'units', 1, 'u', (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), NULL);
INSERT INTO change_log (seq, tbl, pk, op, created_at, branch_id) VALUES (2, 'units', 2, 'u', (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), NULL);
INSERT INTO change_log (seq, tbl, pk, op, created_at, branch_id) VALUES (3, 'units', 3, 'u', (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), NULL);
INSERT INTO units (id, name, fractional, created_at, updated_at) VALUES (1, 'Piece', 0, (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')));
INSERT INTO units (id, name, fractional, created_at, updated_at) VALUES (2, 'KG', 1, (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')));
INSERT INTO units (id, name, fractional, created_at, updated_at) VALUES (3, 'Box', 0, (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')));
INSERT INTO hq_context (id, actor) VALUES (1, NULL);
INSERT INTO market_link (id, token_hash, enrol_hash, enrol_expires_at, enrolled_at, last_seen_at) VALUES (1, NULL, NULL, NULL, NULL, NULL);
