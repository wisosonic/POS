-- The MySQL / MariaDB baseline: everything SQLite migrations 0001 to 0035 build, in one file (docs/25-database-engines.md).
-- Made by scripts/gen-schema.mjs from the SQLite migrations; migrations after 0035 are written by hand for each engine.

CREATE TABLE store_settings (
  id BIGINT NOT NULL PRIMARY KEY,
  name LONGTEXT NOT NULL,
  address LONGTEXT,
  phone LONGTEXT,
  email LONGTEXT,
  logo_path LONGTEXT,
  lbp_rounding BIGINT NOT NULL DEFAULT 5000,
  receipt_footer LONGTEXT NOT NULL DEFAULT ('Thank you!'),
  receipt_width BIGINT NOT NULL DEFAULT 42,
  printer_name LONGTEXT,
  cashier_discount_limit_pct BIGINT NOT NULL DEFAULT 10,
  barcode_unique BIGINT NOT NULL DEFAULT 0,
  cashier_blind_count BIGINT NOT NULL DEFAULT 1,
  CHECK (id = 1),
  CHECK (lbp_rounding >= 1),
  CHECK (receipt_width BETWEEN 20 AND 80),
  CHECK (cashier_discount_limit_pct BETWEEN 0 AND 100),
  CHECK (barcode_unique IN (0, 1)),
  CHECK (cashier_blind_count IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payment_methods (
  code VARCHAR(255) PRIMARY KEY,
  name LONGTEXT NOT NULL,
  active BIGINT NOT NULL DEFAULT 1,
  sort BIGINT NOT NULL DEFAULT 0,
  holder LONGTEXT NOT NULL DEFAULT ('till'),
  CHECK (code IN ('cash', 'whish', 'omt')),
  CHECK (active IN (0, 1)),
  CHECK (holder IN ('till', 'branch'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE counters (
  name VARCHAR(255) PRIMARY KEY,
  value BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE users (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(255) NOT NULL UNIQUE COLLATE utf8mb4_general_ci,
  name LONGTEXT NOT NULL,
  role LONGTEXT NOT NULL,
  password_hash LONGTEXT NOT NULL,
  pin_hash LONGTEXT,
  phone LONGTEXT,
  email LONGTEXT,
  active BIGINT NOT NULL DEFAULT 1,
  must_reset_password BIGINT NOT NULL DEFAULT 0,
  legacy_id BIGINT UNIQUE,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  deleted_at LONGTEXT,
  hq_id BIGINT,
  password_version BIGINT NOT NULL DEFAULT 0,
  CHECK (role IN ('cashier', 'manager', 'admin')),
  CHECK (active IN (0, 1)),
  CHECK (must_reset_password IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE refresh_tokens (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  expires_at LONGTEXT NOT NULL,
  revoked_at LONGTEXT,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE login_attempts (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(255) NOT NULL COLLATE utf8mb4_general_ci,
  success BIGINT NOT NULL,
  at VARCHAR(255) NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (success IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE exchange_rates (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  rate_lbp_per_usd BIGINT NOT NULL,
  effective_from VARCHAR(255) NOT NULL,
  created_by BIGINT,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  hq_id BIGINT,
  CHECK (rate_lbp_per_usd > 0),
  FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE warehouses (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  address LONGTEXT,
  phone LONGTEXT,
  email LONGTEXT,
  legacy_id BIGINT UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE categories (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  legacy_id BIGINT UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE brands (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  legacy_id BIGINT UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE units (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  fractional BIGINT NOT NULL DEFAULT 0,
  legacy_id BIGINT UNIQUE,
  CHECK (fractional IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE suppliers (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  address LONGTEXT,
  phone LONGTEXT,
  email LONGTEXT,
  legacy_id BIGINT UNIQUE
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
  image_path LONGTEXT,
  active BIGINT NOT NULL DEFAULT 1,
  legacy_id BIGINT UNIQUE,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  updated_at VARCHAR(255) NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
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

CREATE TABLE stock_levels (
  product_id BIGINT NOT NULL,
  warehouse_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, warehouse_id),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses (id),
  FOREIGN KEY (product_id) REFERENCES products (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stock_movements (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT NOT NULL,
  warehouse_id BIGINT NOT NULL,
  qty_milli_delta BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  ref_type LONGTEXT,
  ref_id BIGINT,
  user_id BIGINT,
  note LONGTEXT,
  created_at VARCHAR(255) NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (qty_milli_delta <> 0),
  CHECK (reason IN ('sale', 'return', 'purchase', 'adjustment', 'transfer')),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses (id),
  FOREIGN KEY (product_id) REFERENCES products (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customers (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  phone VARCHAR(255),
  address LONGTEXT,
  email LONGTEXT,
  balance_lbp BIGINT NOT NULL DEFAULT 0,
  is_walk_in BIGINT NOT NULL DEFAULT 0,
  legacy_id BIGINT UNIQUE,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  deleted_at LONGTEXT,
  CHECK (balance_lbp >= 0),
  CHECK (is_walk_in IN (0, 1)),
  CHECK (is_walk_in = 0 OR balance_lbp = 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE register_sessions (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  terminal_id VARCHAR(255) NOT NULL,
  opened_by BIGINT,
  opened_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  closed_by BIGINT,
  closed_at LONGTEXT,
  status LONGTEXT NOT NULL DEFAULT ('open'),
  legacy_id BIGINT UNIQUE,
  CHECK (status IN ('open', 'closed')),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  FOREIGN KEY (closed_by) REFERENCES users (id),
  FOREIGN KEY (opened_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE register_movements (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  session_id BIGINT NOT NULL,
  type LONGTEXT NOT NULL,
  from_method VARCHAR(255),
  from_currency LONGTEXT,
  to_method VARCHAR(255),
  to_currency LONGTEXT,
  amount BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  user_id BIGINT,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (type IN ('in', 'out', 'transfer')),
  CHECK (from_currency IN ('USD', 'LBP')),
  CHECK (to_currency IN ('USD', 'LBP')),
  CHECK (amount > 0),
  CHECK (CHAR_LENGTH(trim(reason)) > 0),
  CHECK ( (type = 'in' AND to_method IS NOT NULL AND to_currency IS NOT NULL AND from_method IS NULL) OR (type = 'out' AND from_method IS NOT NULL AND from_currency IS NOT NULL AND to_method IS NULL) OR (type = 'transfer' AND from_method IS NOT NULL AND from_currency IS NOT NULL AND to_method IS NOT NULL AND to_currency IS NOT NULL) ),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (to_method) REFERENCES payment_methods (code),
  FOREIGN KEY (from_method) REFERENCES payment_methods (code),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sales (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ref BIGINT NOT NULL UNIQUE,
  session_id BIGINT,
  user_id BIGINT,
  customer_id BIGINT NOT NULL,
  warehouse_id BIGINT NOT NULL,
  rate_lbp_per_usd BIGINT NOT NULL,
  subtotal_lbp BIGINT NOT NULL,
  discount_lbp BIGINT NOT NULL DEFAULT 0,
  shipping_lbp BIGINT NOT NULL DEFAULT 0,
  rounding_lbp BIGINT NOT NULL DEFAULT 0,
  total_lbp BIGINT NOT NULL,
  paid_lbp BIGINT NOT NULL DEFAULT 0,
  change_lbp BIGINT NOT NULL DEFAULT 0,
  rest_lbp BIGINT NOT NULL DEFAULT 0,
  profit_lbp BIGINT NOT NULL DEFAULT 0,
  status LONGTEXT NOT NULL,
  notes LONGTEXT NOT NULL DEFAULT (''),
  client_sale_id VARCHAR(255) UNIQUE,
  idempotency_key VARCHAR(255) UNIQUE,
  legacy_id BIGINT UNIQUE,
  created_at VARCHAR(255) NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (rate_lbp_per_usd > 0),
  CHECK (subtotal_lbp >= 0),
  CHECK (discount_lbp >= 0),
  CHECK (shipping_lbp >= 0),
  CHECK (total_lbp >= 0),
  CHECK (paid_lbp >= 0),
  CHECK (change_lbp >= 0),
  CHECK (rest_lbp >= 0),
  CHECK (status IN ('paid', 'partial', 'unpaid', 'void')),
  CHECK (paid_lbp + rest_lbp = total_lbp OR status = 'void'),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses (id),
  FOREIGN KEY (customer_id) REFERENCES customers (id),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sale_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sale_id BIGINT NOT NULL,
  product_id BIGINT,
  name_snap LONGTEXT NOT NULL,
  receipt_name_snap LONGTEXT,
  barcode_snap LONGTEXT NOT NULL DEFAULT (''),
  brand_snap LONGTEXT NOT NULL DEFAULT (''),
  unit_snap LONGTEXT NOT NULL DEFAULT (''),
  qty_milli BIGINT NOT NULL,
  unit_price_lbp BIGINT NOT NULL,
  unit_cost_lbp BIGINT NOT NULL DEFAULT 0,
  line_total_lbp BIGINT NOT NULL,
  legacy_id BIGINT,
  CHECK (qty_milli > 0),
  CHECK (unit_price_lbp >= 0),
  CHECK (unit_cost_lbp >= 0),
  CHECK (line_total_lbp >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (sale_id) REFERENCES sales (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customer_payments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  session_id BIGINT,
  user_id BIGINT,
  amount_lbp BIGINT NOT NULL,
  idempotency_key VARCHAR(255) UNIQUE,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (amount_lbp > 0),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id),
  FOREIGN KEY (customer_id) REFERENCES customers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payment_allocations (
  customer_payment_id BIGINT NOT NULL,
  sale_id BIGINT NOT NULL,
  amount_lbp BIGINT NOT NULL,
  PRIMARY KEY (customer_payment_id, sale_id),
  CHECK (amount_lbp > 0),
  FOREIGN KEY (sale_id) REFERENCES sales (id),
  FOREIGN KEY (customer_payment_id) REFERENCES customer_payments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sale_id BIGINT,
  customer_payment_id BIGINT,
  method VARCHAR(255) NOT NULL,
  currency LONGTEXT NOT NULL,
  amount BIGINT NOT NULL,
  rate_snap BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (amount > 0),
  CHECK (rate_snap > 0),
  CHECK ((sale_id IS NULL) <> (customer_payment_id IS NULL)),
  FOREIGN KEY (method) REFERENCES payment_methods (code),
  FOREIGN KEY (customer_payment_id) REFERENCES customer_payments (id),
  FOREIGN KEY (sale_id) REFERENCES sales (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE returns (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ref BIGINT NOT NULL UNIQUE,
  sale_id BIGINT NOT NULL,
  session_id BIGINT,
  user_id BIGINT,
  reason LONGTEXT NOT NULL DEFAULT (''),
  refund_lbp BIGINT NOT NULL DEFAULT 0,
  balance_reduced_lbp BIGINT NOT NULL DEFAULT 0,
  refund_method VARCHAR(255),
  refund_currency LONGTEXT,
  refund_amount BIGINT,
  idempotency_key VARCHAR(255) UNIQUE,
  legacy_id BIGINT UNIQUE,
  created_at VARCHAR(255) NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (refund_lbp >= 0),
  CHECK (balance_reduced_lbp >= 0),
  CHECK (refund_currency IN ('USD', 'LBP')),
  CHECK (refund_amount IS NULL OR refund_amount > 0),
  FOREIGN KEY (refund_method) REFERENCES payment_methods (code),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id),
  FOREIGN KEY (sale_id) REFERENCES sales (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE return_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  return_id BIGINT NOT NULL,
  sale_item_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  amount_lbp BIGINT NOT NULL,
  CHECK (qty_milli > 0),
  CHECK (amount_lbp >= 0),
  FOREIGN KEY (sale_item_id) REFERENCES sale_items (id),
  FOREIGN KEY (return_id) REFERENCES returns (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE holds (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT,
  customer_id BIGINT,
  note LONGTEXT NOT NULL DEFAULT (''),
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  FOREIGN KEY (customer_id) REFERENCES customers (id),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hold_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  hold_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  price_lbp BIGINT NOT NULL,
  CHECK (qty_milli > 0),
  CHECK (price_lbp >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (hold_id) REFERENCES holds (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchases (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ref BIGINT NOT NULL UNIQUE,
  supplier_id BIGINT,
  warehouse_id BIGINT NOT NULL,
  status LONGTEXT NOT NULL DEFAULT ('draft'),
  currency LONGTEXT NOT NULL DEFAULT ('LBP'),
  total_minor BIGINT NOT NULL DEFAULT 0,
  paid_minor BIGINT NOT NULL DEFAULT 0,
  payment_type LONGTEXT,
  idempotency_key VARCHAR(255) UNIQUE,
  legacy_id BIGINT UNIQUE,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  received_at LONGTEXT,
  CHECK (status IN ('draft', 'ordered', 'received')),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (total_minor >= 0),
  CHECK (paid_minor >= 0),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses (id),
  FOREIGN KEY (supplier_id) REFERENCES suppliers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchase_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  purchase_id BIGINT NOT NULL,
  product_id BIGINT,
  name_snap LONGTEXT NOT NULL DEFAULT (''),
  qty_milli BIGINT NOT NULL,
  cost_minor BIGINT NOT NULL DEFAULT 0,
  received_milli BIGINT NOT NULL DEFAULT 0,
  legacy_id BIGINT,
  CHECK (qty_milli > 0),
  CHECK (cost_minor >= 0),
  CHECK (received_milli >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (purchase_id) REFERENCES purchases (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expense_categories (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  legacy_id BIGINT UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expenses (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category_id BIGINT,
  session_id BIGINT,
  title LONGTEXT NOT NULL,
  reference LONGTEXT NOT NULL DEFAULT (''),
  note LONGTEXT,
  amount_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL DEFAULT ('LBP'),
  legacy_id BIGINT UNIQUE,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (amount_minor >= 0),
  CHECK (currency IN ('USD', 'LBP')),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id),
  FOREIGN KEY (category_id) REFERENCES expense_categories (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE service_categories (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  legacy_id BIGINT UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE service_sales (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category_id BIGINT,
  customer_id BIGINT,
  user_id BIGINT,
  reference LONGTEXT NOT NULL DEFAULT (''),
  note LONGTEXT,
  cost_minor BIGINT NOT NULL DEFAULT 0,
  fee_minor BIGINT NOT NULL DEFAULT 0,
  profit_minor BIGINT NOT NULL DEFAULT 0,
  currency LONGTEXT NOT NULL DEFAULT ('LBP'),
  legacy_id BIGINT UNIQUE,
  created_at VARCHAR(255) NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  session_id BIGINT,
  CHECK (currency IN ('USD', 'LBP')),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (customer_id) REFERENCES customers (id),
  FOREIGN KEY (category_id) REFERENCES service_categories (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE audit_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT,
  action VARCHAR(255) NOT NULL,
  entity VARCHAR(255) NOT NULL,
  entity_id VARCHAR(255),
  before_json LONGTEXT,
  after_json LONGTEXT,
  created_at VARCHAR(255) NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE idempotency_keys (
  "key" VARCHAR(255) NOT NULL,
  scope VARCHAR(255) NOT NULL,
  request_hash LONGTEXT NOT NULL,
  status_code BIGINT NOT NULL,
  response_json LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  PRIMARY KEY (scope, "key")
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE purchase_payments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  purchase_id BIGINT NOT NULL,
  amount_minor BIGINT NOT NULL,
  note LONGTEXT,
  user_id BIGINT,
  idempotency_key VARCHAR(255) UNIQUE,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (amount_minor > 0),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (purchase_id) REFERENCES purchases (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stocktakes (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL DEFAULT (''),
  status LONGTEXT NOT NULL DEFAULT ('open'),
  created_by BIGINT,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  finished_by BIGINT,
  finished_at LONGTEXT,
  idempotency_key VARCHAR(255) UNIQUE,
  deleted_at LONGTEXT,
  CHECK (status IN ('open', 'committed', 'cancelled')),
  CHECK ((status = 'open') = (finished_at IS NULL)),
  FOREIGN KEY (finished_by) REFERENCES users (id),
  FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stocktake_lines (
  stocktake_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  system_milli BIGINT NOT NULL,
  counted_milli BIGINT NOT NULL,
  counted_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  PRIMARY KEY (stocktake_id, product_id),
  CHECK (counted_milli >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (stocktake_id) REFERENCES stocktakes (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sale_delete_unlock (
  sale_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE approvals (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  scope LONGTEXT NOT NULL,
  requested_by BIGINT NOT NULL,
  approved_by BIGINT NOT NULL,
  max_pct DOUBLE,
  sale_id BIGINT,
  max_lbp BIGINT,
  product_id BIGINT,
  price_lbp BIGINT,
  expires_at LONGTEXT NOT NULL,
  used_at LONGTEXT,
  created_at LONGTEXT NOT NULL DEFAULT (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')),
  CHECK (scope IN ('discount', 'return', 'void', 'price', 'delete')),
  CHECK (max_pct IS NULL OR (max_pct >= 0 AND max_pct <= 100)),
  CHECK (max_lbp IS NULL OR max_lbp > 0),
  CHECK (price_lbp IS NULL OR price_lbp >= 0),
  CHECK ( (scope = 'discount' AND max_pct IS NOT NULL AND sale_id IS NULL AND max_lbp IS NULL AND product_id IS NULL AND price_lbp IS NULL) OR (scope = 'return' AND max_pct IS NULL AND sale_id IS NOT NULL AND max_lbp IS NOT NULL AND product_id IS NULL AND price_lbp IS NULL) OR (scope IN ('void', 'delete') AND max_pct IS NULL AND sale_id IS NOT NULL AND max_lbp IS NULL AND product_id IS NULL AND price_lbp IS NULL) OR (scope = 'price' AND max_pct IS NULL AND sale_id IS NULL AND max_lbp IS NULL AND product_id IS NOT NULL AND price_lbp IS NOT NULL) ),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (sale_id) REFERENCES sales (id),
  FOREIGN KEY (approved_by) REFERENCES users (id),
  FOREIGN KEY (requested_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE branches (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  active BIGINT NOT NULL DEFAULT 1,
  created_at LONGTEXT NOT NULL,
  kind LONGTEXT NOT NULL DEFAULT ('sale'),
  CHECK (CHAR_LENGTH(code) BETWEEN 1 AND 8),
  CHECK (active IN (0, 1)),
  CHECK (kind IN ('sale', 'stock'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE terminals (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  branch_id BIGINT NOT NULL,
  warehouse_id BIGINT,
  code VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  token_hash VARCHAR(255) UNIQUE,
  enrol_hash VARCHAR(255) UNIQUE,
  enrol_expires_at LONGTEXT,
  enrolled_at LONGTEXT,
  active BIGINT NOT NULL DEFAULT 1,
  created_at LONGTEXT NOT NULL,
  print_mode LONGTEXT NOT NULL DEFAULT ('server'),
  agent_token_hash VARCHAR(255),
  agent_enrol_hash VARCHAR(255),
  agent_enrol_expires_at LONGTEXT,
  agent_seen_at LONGTEXT,
  CHECK (CHAR_LENGTH(code) BETWEEN 1 AND 32),
  CHECK (active IN (0, 1)),
  CHECK (print_mode IN ('server', 'agent')),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses (id),
  FOREIGN KEY (branch_id) REFERENCES branches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE print_jobs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  terminal_id BIGINT NOT NULL,
  sale_id BIGINT,
  user_id BIGINT,
  kind LONGTEXT NOT NULL,
  bytes LONGBLOB NOT NULL,
  duplicate BIGINT NOT NULL DEFAULT 0,
  drawer BIGINT NOT NULL DEFAULT 0,
  status VARCHAR(250) NOT NULL DEFAULT 'queued',
  attempts BIGINT NOT NULL DEFAULT 0,
  error LONGTEXT,
  created_at LONGTEXT NOT NULL,
  sent_at LONGTEXT,
  finished_at LONGTEXT,
  CHECK (kind IN ('receipt')),
  CHECK (duplicate IN (0, 1)),
  CHECK (drawer IN (0, 1)),
  CHECK (status IN ('queued', 'sent', 'printed', 'failed', 'cancelled', 'expired')),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (terminal_id) REFERENCES terminals (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hq_link (
  id BIGINT NOT NULL PRIMARY KEY,
  hq_url LONGTEXT NOT NULL,
  branch_token LONGTEXT NOT NULL,
  hq_branch_id BIGINT NOT NULL,
  hq_branch_code LONGTEXT NOT NULL,
  hq_branch_name LONGTEXT NOT NULL,
  connected_at LONGTEXT NOT NULL,
  last_ok_at LONGTEXT,
  last_error LONGTEXT,
  CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sync_control (
  id BIGINT NOT NULL PRIMARY KEY,
  capture BIGINT NOT NULL DEFAULT 0,
  last_push_at LONGTEXT,
  down_cursor BIGINT NOT NULL DEFAULT 0,
  catalog_hq_url LONGTEXT,
  instance_id LONGTEXT,
  restore_state LONGTEXT,
  restore_progress LONGTEXT,
  restore_error LONGTEXT,
  CHECK (id = 1),
  CHECK (capture IN (0, 1)),
  CHECK (restore_state IS NULL OR restore_state IN ('blocked', 'pending', 'running', 'failed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sync_outbox (
  seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tbl LONGTEXT NOT NULL,
  pk BIGINT NOT NULL,
  op LONGTEXT NOT NULL,
  CHECK (op IN ('u', 'd'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sync_snapshot (
  tbl VARCHAR(255) PRIMARY KEY,
  upto BIGINT NOT NULL,
  next_pk BIGINT NOT NULL DEFAULT 0,
  done BIGINT NOT NULL DEFAULT 0,
  CHECK (done IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE wallet_entries (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  method VARCHAR(250) NOT NULL,
  currency VARCHAR(250) NOT NULL,
  amount BIGINT NOT NULL,
  kind LONGTEXT NOT NULL,
  ref_type LONGTEXT,
  ref_id BIGINT,
  session_id BIGINT,
  user_id BIGINT,
  reason LONGTEXT,
  created_at LONGTEXT NOT NULL,
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (amount <> 0),
  CHECK (kind IN ('sale', 'customer_payment', 'refund', 'movement', 'correction')),
  CHECK (kind NOT IN ('movement', 'correction') OR CHAR_LENGTH(trim(coalesce(reason, ''))) > 0),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id),
  FOREIGN KEY (method) REFERENCES payment_methods (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE wallet_counts (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  method VARCHAR(250) NOT NULL,
  currency VARCHAR(250) NOT NULL,
  counted BIGINT NOT NULL,
  expected BIGINT,
  variance BIGINT,
  entry_mark BIGINT NOT NULL,
  purpose LONGTEXT NOT NULL,
  note LONGTEXT,
  counted_by BIGINT NOT NULL,
  counted_at LONGTEXT NOT NULL,
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (counted >= 0),
  CHECK (purpose IN ('opening', 'closing', 'check')),
  CHECK ((expected IS NULL) = (variance IS NULL)),
  FOREIGN KEY (counted_by) REFERENCES users (id),
  FOREIGN KEY (method) REFERENCES payment_methods (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE register_balances (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  session_id BIGINT NOT NULL,
  method VARCHAR(250) NOT NULL,
  currency VARCHAR(250) NOT NULL,
  opening BIGINT NOT NULL,
  expected BIGINT NOT NULL,
  counted BIGINT,
  variance BIGINT,
  UNIQUE (session_id, method, currency),
  CHECK (currency IN ('USD', 'LBP')),
  CHECK (opening >= 0),
  FOREIGN KEY (method) REFERENCES payment_methods (code),
  FOREIGN KEY (session_id) REFERENCES register_sessions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE shipments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  to_branch_id BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  note LONGTEXT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at LONGTEXT NOT NULL,
  CHECK (reason IN ('supply', 'rebalance', 'return')),
  CHECK (item_count > 0),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE shipment_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  shipment_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_cost BIGINT NOT NULL,
  CHECK (qty_milli > 0),
  CHECK (unit_cost >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (shipment_id) REFERENCES shipments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE receipts (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  incoming_id BIGINT NOT NULL UNIQUE,
  from_branch_id BIGINT NOT NULL,
  user_id BIGINT,
  note LONGTEXT,
  created_at LONGTEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE receipt_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  receipt_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_expected_milli BIGINT NOT NULL,
  qty_counted_milli BIGINT NOT NULL,
  reason LONGTEXT,
  CHECK (qty_expected_milli > 0),
  CHECK (qty_counted_milli >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (receipt_id) REFERENCES receipts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE branch_directory (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code LONGTEXT NOT NULL,
  name LONGTEXT NOT NULL,
  kind LONGTEXT NOT NULL,
  active BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE incoming_shipments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  from_branch_id BIGINT NOT NULL,
  to_branch_id BIGINT NOT NULL,
  shipment_id BIGINT NOT NULL,
  reason LONGTEXT NOT NULL,
  note LONGTEXT,
  shipped_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE incoming_shipment_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  incoming_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_cost BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stock_requests (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  note LONGTEXT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at LONGTEXT NOT NULL,
  CHECK (item_count > 0),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stock_request_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  CHECK (qty_milli > 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (request_id) REFERENCES stock_requests (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pick_results (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  pick_list_id BIGINT NOT NULL UNIQUE,
  shipment_id BIGINT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at LONGTEXT NOT NULL,
  CHECK (item_count > 0),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (shipment_id) REFERENCES shipments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pick_result_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  result_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_asked_milli BIGINT NOT NULL,
  qty_shipped_milli BIGINT NOT NULL,
  CHECK (qty_asked_milli > 0),
  CHECK (qty_shipped_milli >= 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (result_id) REFERENCES pick_results (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE pick_lists (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  for_branch_id BIGINT NOT NULL,
  stock_branch_id BIGINT NOT NULL,
  request_id BIGINT NOT NULL,
  status LONGTEXT NOT NULL,
  note LONGTEXT,
  opened_at LONGTEXT NOT NULL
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
  status LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE po_receipts (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  delivery_id BIGINT NOT NULL,
  note LONGTEXT,
  item_count BIGINT NOT NULL,
  user_id BIGINT,
  created_at LONGTEXT NOT NULL,
  CHECK (item_count > 0),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE po_receipt_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  receipt_id BIGINT NOT NULL,
  item_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  CHECK (qty_milli > 0),
  FOREIGN KEY (product_id) REFERENCES products (id),
  FOREIGN KEY (receipt_id) REFERENCES po_receipts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expected_deliveries (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  stock_branch_id BIGINT NOT NULL,
  supplier_id BIGINT,
  currency LONGTEXT NOT NULL,
  status LONGTEXT NOT NULL,
  note LONGTEXT,
  ordered_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE expected_delivery_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  delivery_id BIGINT NOT NULL,
  line_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  qty_milli BIGINT NOT NULL,
  unit_cost_minor BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE chain_payments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  customer_payment_id BIGINT NOT NULL,
  phone_key LONGTEXT NOT NULL,
  amount_lbp BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  CHECK (amount_lbp > 0),
  FOREIGN KEY (customer_payment_id) REFERENCES customer_payments (id),
  FOREIGN KEY (customer_id) REFERENCES customers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payment_order_results (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL UNIQUE,
  applied_lbp BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  CHECK (applied_lbp >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE payment_orders (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  sale_id BIGINT NOT NULL,
  amount_lbp BIGINT NOT NULL,
  from_branch_id BIGINT NOT NULL,
  chain_payment_id BIGINT NOT NULL,
  to_branch_id BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customer_chain (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  branch_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL UNIQUE,
  others_lbp BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE employees (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) NOT NULL,
  name LONGTEXT NOT NULL,
  active BIGINT NOT NULL,
  pin_hash LONGTEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE attendance_punches (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT NOT NULL,
  kind LONGTEXT NOT NULL,
  user_id BIGINT,
  created_at VARCHAR(255) NOT NULL,
  CHECK (kind IN ('in', 'out')),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE attendance_failures (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) NOT NULL,
  at VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE online_orders (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_name LONGTEXT NOT NULL,
  phone LONGTEXT NOT NULL,
  zone_name LONGTEXT NOT NULL,
  address LONGTEXT NOT NULL,
  note LONGTEXT,
  rate_lbp_per_usd BIGINT NOT NULL,
  rounding_lbp BIGINT NOT NULL,
  subtotal_lbp BIGINT NOT NULL,
  fee_lbp BIGINT NOT NULL,
  total_lbp BIGINT NOT NULL,
  status LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE online_order_items (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  name LONGTEXT NOT NULL,
  qty_milli BIGINT NOT NULL,
  price_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  line_total_lbp BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE order_fulfilment (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  type VARCHAR(255) NOT NULL,
  detail LONGTEXT,
  user_id BIGINT,
  created_at LONGTEXT NOT NULL,
  UNIQUE (order_id, type),
  CHECK (type IN ('accepted', 'ready', 'dispatched', 'delivered', 'failed', 'rejected')),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE drivers (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  active BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE driver_reports (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  driver_id BIGINT NOT NULL,
  outcome LONGTEXT NOT NULL,
  cash_lbp BIGINT NOT NULL,
  reason LONGTEXT,
  created_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE delivery_runs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  driver_id BIGINT,
  created_by BIGINT,
  created_at LONGTEXT NOT NULL,
  FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE delivery_run_orders (
  order_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES delivery_runs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hq_request (
  id BIGINT NOT NULL PRIMARY KEY,
  hq_url LONGTEXT NOT NULL,
  request_id BIGINT NOT NULL,
  secret LONGTEXT NOT NULL,
  name LONGTEXT NOT NULL,
  kind LONGTEXT NOT NULL,
  code_wanted LONGTEXT,
  note LONGTEXT,
  requested_by BIGINT,
  requested_at LONGTEXT NOT NULL,
  status LONGTEXT NOT NULL DEFAULT ('pending'),
  decline_reason LONGTEXT,
  checked_at LONGTEXT,
  last_error LONGTEXT,
  CHECK (id = 1),
  CHECK (kind IN ('sale', 'stock')),
  CHECK (status IN ('pending', 'declined', 'failed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE INDEX ix_refresh_tokens_user ON refresh_tokens (user_id);
CREATE INDEX ix_login_attempts_user_at ON login_attempts (username, at);
CREATE INDEX ix_exchange_rates_effective ON exchange_rates (effective_from);
CREATE INDEX ix_products_barcode ON products (barcode);
CREATE INDEX ix_products_category ON products (category_id);
CREATE INDEX ix_products_updated ON products (updated_at);
CREATE INDEX ix_stock_movements_product ON stock_movements (product_id, created_at);
CREATE INDEX ix_customers_phone ON customers (phone);
CREATE INDEX ix_sales_created ON sales (created_at);
CREATE INDEX ix_sales_session ON sales (session_id);
CREATE INDEX ix_sales_customer_open ON sales (customer_id, created_at);
CREATE INDEX ix_sale_items_sale ON sale_items (sale_id);
CREATE INDEX ix_sale_items_product ON sale_items (product_id);
CREATE INDEX ix_customer_payments_customer ON customer_payments (customer_id);
CREATE INDEX ix_payments_sale ON payments (sale_id);
CREATE INDEX ix_payments_customer_payment ON payments (customer_payment_id);
CREATE INDEX ix_return_items_sale_item ON return_items (sale_item_id);
CREATE INDEX ix_purchase_items_purchase ON purchase_items (purchase_id);
CREATE INDEX ix_audit_entity ON audit_log (entity, entity_id);
CREATE INDEX ix_audit_action ON audit_log (action, created_at);
CREATE INDEX ix_purchase_payments_purchase ON purchase_payments (purchase_id);
CREATE UNIQUE INDEX ux_sale_items_legacy ON sale_items (legacy_id);
CREATE UNIQUE INDEX ux_purchase_items_legacy ON purchase_items (legacy_id);
CREATE INDEX ix_sales_customer ON sales (customer_id, id);
CREATE INDEX ix_sales_user ON sales (user_id, id);
CREATE INDEX ix_returns_created ON returns (created_at);
CREATE INDEX ix_service_sales_created ON service_sales (created_at);
CREATE UNIQUE INDEX ux_terminals_agent_token ON terminals (agent_token_hash);
CREATE UNIQUE INDEX ux_terminals_agent_enrol ON terminals (agent_enrol_hash);
CREATE INDEX ix_print_jobs_queue ON print_jobs (terminal_id, status, id);
CREATE INDEX ix_print_jobs_sale ON print_jobs (sale_id);
CREATE UNIQUE INDEX ux_exchange_rates_hq ON exchange_rates (hq_id);
CREATE INDEX ix_wallet_entries_bucket ON wallet_entries (method, currency, id);
CREATE INDEX ix_wallet_entries_session ON wallet_entries (session_id);
CREATE INDEX ix_wallet_counts_bucket ON wallet_counts (method, currency, id);
CREATE INDEX ix_shipment_items_shipment ON shipment_items (shipment_id);
CREATE INDEX ix_receipt_items_receipt ON receipt_items (receipt_id);
CREATE INDEX ix_incoming_items_incoming ON incoming_shipment_items (incoming_id);
CREATE INDEX ix_stock_request_items_request ON stock_request_items (request_id);
CREATE INDEX ix_pick_result_items_result ON pick_result_items (result_id);
CREATE INDEX ix_pick_list_items_list ON pick_list_items (pick_list_id);
CREATE INDEX ix_request_status_request ON request_status (request_id);
CREATE INDEX ix_po_receipt_items_receipt ON po_receipt_items (receipt_id);
CREATE INDEX ix_expected_items_delivery ON expected_delivery_items (delivery_id);
CREATE INDEX ix_payment_orders_sale ON payment_orders (sale_id);
CREATE INDEX ix_employees_code ON employees (code);
CREATE INDEX ix_attendance_punches_employee ON attendance_punches (employee_id, created_at);
CREATE INDEX ix_attendance_failures_code ON attendance_failures (code, at);
CREATE INDEX ix_online_order_items_order ON online_order_items (order_id);
CREATE INDEX ix_order_fulfilment_order ON order_fulfilment (order_id);
CREATE INDEX ix_driver_reports_order ON driver_reports (order_id);
CREATE INDEX ix_delivery_run_orders_run ON delivery_run_orders (run_id);
CREATE UNIQUE INDEX ux_users_hq ON users (hq_id);
CREATE TRIGGER ux_customers_one_walk_in_ins BEFORE INSERT ON customers FOR EACH ROW BEGIN IF NEW.is_walk_in = 1 AND EXISTS (SELECT 1 FROM customers WHERE is_walk_in = NEW.is_walk_in AND (is_walk_in = 1)) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_customers_one_walk_in'; END IF; END;
CREATE TRIGGER ux_customers_one_walk_in_upd BEFORE UPDATE ON customers FOR EACH ROW BEGIN IF NEW.is_walk_in = 1 AND EXISTS (SELECT 1 FROM customers WHERE is_walk_in = NEW.is_walk_in AND (is_walk_in = 1) AND id <> NEW.id) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_customers_one_walk_in'; END IF; END;
CREATE TRIGGER ux_register_one_open_per_terminal_ins BEFORE INSERT ON register_sessions FOR EACH ROW BEGIN IF NEW.status = 'open' AND EXISTS (SELECT 1 FROM register_sessions WHERE terminal_id = NEW.terminal_id AND (status = 'open')) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_register_one_open_per_terminal'; END IF; END;
CREATE TRIGGER ux_register_one_open_per_terminal_upd BEFORE UPDATE ON register_sessions FOR EACH ROW BEGIN IF NEW.status = 'open' AND EXISTS (SELECT 1 FROM register_sessions WHERE terminal_id = NEW.terminal_id AND (status = 'open') AND id <> NEW.id) THEN SIGNAL SQLSTATE '23000' SET MYSQL_ERRNO = 1062, MESSAGE_TEXT = 'Duplicate entry for ux_register_one_open_per_terminal'; END IF; END;

CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON stock_movements FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stock_movements is append-only'; END;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log is append-only'; END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log is append-only'; END;
CREATE TRIGGER payments_no_update BEFORE UPDATE ON payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payments is append-only'; END;
CREATE TRIGGER sale_items_no_update BEFORE UPDATE ON sale_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sale_items is append-only'; END;
CREATE TRIGGER customer_payments_no_update BEFORE UPDATE ON customer_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'customer_payments is append-only'; END;
CREATE TRIGGER customer_payments_no_delete BEFORE DELETE ON customer_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'customer_payments is append-only'; END;
CREATE TRIGGER payment_allocations_no_update BEFORE UPDATE ON payment_allocations FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payment_allocations is append-only'; END;
CREATE TRIGGER payment_allocations_no_delete BEFORE DELETE ON payment_allocations FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payment_allocations is append-only'; END;
CREATE TRIGGER returns_no_update BEFORE UPDATE ON returns FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'returns is append-only'; END;
CREATE TRIGGER return_items_no_update BEFORE UPDATE ON return_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'return_items is append-only'; END;
CREATE TRIGGER register_movements_no_update BEFORE UPDATE ON register_movements FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'register_movements is append-only'; END;
CREATE TRIGGER register_movements_no_delete BEFORE DELETE ON register_movements FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'register_movements is append-only'; END;
CREATE TRIGGER sales_immutable_fields BEFORE UPDATE ON sales FOR EACH ROW BEGIN IF NOT (NEW.ref <=> OLD.ref) OR NOT (NEW.session_id <=> OLD.session_id) OR NOT (NEW.user_id <=> OLD.user_id) OR NOT (NEW.customer_id <=> OLD.customer_id) OR NOT (NEW.warehouse_id <=> OLD.warehouse_id) OR NOT (NEW.rate_lbp_per_usd <=> OLD.rate_lbp_per_usd) OR NOT (NEW.subtotal_lbp <=> OLD.subtotal_lbp) OR NOT (NEW.discount_lbp <=> OLD.discount_lbp) OR NOT (NEW.shipping_lbp <=> OLD.shipping_lbp) OR NOT (NEW.rounding_lbp <=> OLD.rounding_lbp) OR NOT (NEW.total_lbp <=> OLD.total_lbp) OR NOT (NEW.change_lbp <=> OLD.change_lbp) OR NOT (NEW.profit_lbp <=> OLD.profit_lbp) OR NOT (NEW.client_sale_id <=> OLD.client_sale_id) OR NOT (NEW.idempotency_key <=> OLD.idempotency_key) OR NOT (NEW.legacy_id <=> OLD.legacy_id) OR NOT (NEW.created_at <=> OLD.created_at) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sale totals are immutable; use a return or a void'; END IF; END;
CREATE TRIGGER register_sessions_closed_immutable BEFORE UPDATE ON register_sessions FOR EACH ROW BEGIN IF OLD.status = 'closed' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a closed register session cannot be changed'; END IF; END;
CREATE TRIGGER purchase_payments_no_update BEFORE UPDATE ON purchase_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'purchase_payments is append-only'; END;
CREATE TRIGGER purchase_payments_no_delete BEFORE DELETE ON purchase_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'purchase_payments is append-only'; END;
CREATE TRIGGER purchases_cannot_overpay BEFORE UPDATE ON purchases FOR EACH ROW BEGIN IF (NOT (NEW.paid_minor <=> OLD.paid_minor)) AND (NEW.paid_minor > NEW.total_minor) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a purchase cannot be paid beyond its total'; END IF; END;
CREATE TRIGGER purchases_received_immutable BEFORE UPDATE ON purchases FOR EACH ROW BEGIN IF (NOT (NEW.supplier_id <=> OLD.supplier_id) OR NOT (NEW.warehouse_id <=> OLD.warehouse_id) OR NOT (NEW.currency <=> OLD.currency) OR NOT (NEW.total_minor <=> OLD.total_minor)) AND (OLD.status = 'received') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a received purchase cannot be changed'; END IF; END;
CREATE TRIGGER purchases_no_delete BEFORE DELETE ON purchases FOR EACH ROW BEGIN IF OLD.status <> 'draft' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'only a draft purchase can be deleted'; END IF; END;
CREATE TRIGGER purchase_items_received_immutable BEFORE UPDATE ON purchase_items FOR EACH ROW BEGIN IF (NOT (NEW.product_id <=> OLD.product_id) OR NOT (NEW.qty_milli <=> OLD.qty_milli) OR NOT (NEW.cost_minor <=> OLD.cost_minor)) AND (OLD.received_milli > 0) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a line that has been received cannot be changed'; END IF; END;
CREATE TRIGGER purchase_items_cannot_overreceive BEFORE UPDATE ON purchase_items FOR EACH ROW BEGIN IF (NOT (NEW.received_milli <=> OLD.received_milli)) AND (NEW.received_milli > NEW.qty_milli) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'cannot receive more than was ordered'; END IF; END;
CREATE TRIGGER stocktakes_no_delete BEFORE DELETE ON stocktakes FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stocktakes is append-only'; END;
CREATE TRIGGER stocktake_lines_insert_open BEFORE INSERT ON stocktake_lines FOR EACH ROW BEGIN IF (SELECT status FROM stocktakes WHERE id = NEW.stocktake_id) <> 'open' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a finished stocktake cannot be changed'; END IF; END;
CREATE TRIGGER stocktake_lines_update_open BEFORE UPDATE ON stocktake_lines FOR EACH ROW BEGIN IF (SELECT status FROM stocktakes WHERE id = OLD.stocktake_id) <> 'open' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a finished stocktake cannot be changed'; END IF; END;
CREATE TRIGGER stocktake_lines_delete_open BEFORE DELETE ON stocktake_lines FOR EACH ROW BEGIN IF (SELECT status FROM stocktakes WHERE id = OLD.stocktake_id) <> 'open' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a finished stocktake cannot be changed'; END IF; END;
CREATE TRIGGER service_sales_no_update BEFORE UPDATE ON service_sales FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'service_sales is append-only'; END;
CREATE TRIGGER service_sales_no_delete BEFORE DELETE ON service_sales FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'service_sales is append-only'; END;
CREATE TRIGGER products_barcode_unique_insert BEFORE INSERT ON products FOR EACH ROW BEGIN IF NEW.barcode <> '' AND NEW.active = 1 AND (SELECT barcode_unique FROM store_settings WHERE id = 1) = 1 AND EXISTS (SELECT 1 FROM products WHERE barcode = NEW.barcode AND active = 1) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DUPLICATE_BARCODE'; END IF; END;
CREATE TRIGGER products_barcode_unique_update BEFORE UPDATE ON products FOR EACH ROW BEGIN IF (NOT (NEW.barcode <=> OLD.barcode) OR NOT (NEW.active <=> OLD.active)) AND (NEW.barcode <> '' AND NEW.active = 1 AND (SELECT barcode_unique FROM store_settings WHERE id = 1) = 1 AND EXISTS (SELECT 1 FROM products WHERE barcode = NEW.barcode AND active = 1 AND id <> NEW.id)) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DUPLICATE_BARCODE'; END IF; END;
CREATE TRIGGER stocktakes_finished_immutable BEFORE UPDATE ON stocktakes FOR EACH ROW BEGIN IF OLD.status <> 'open' AND NOT ( OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND NEW.id = OLD.id AND NEW.name = OLD.name AND NEW.status = OLD.status AND (NEW.created_by <=> OLD.created_by) AND NEW.created_at = OLD.created_at AND (NEW.finished_by <=> OLD.finished_by) AND (NEW.finished_at <=> OLD.finished_at) AND (NEW.idempotency_key <=> OLD.idempotency_key) ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a finished stocktake cannot be changed'; END IF; END;
CREATE TRIGGER sales_no_delete BEFORE DELETE ON sales FOR EACH ROW BEGIN IF NOT EXISTS (SELECT 1 FROM sale_delete_unlock WHERE sale_id = OLD.id) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sales is append-only'; END IF; END;
CREATE TRIGGER sale_items_no_delete BEFORE DELETE ON sale_items FOR EACH ROW BEGIN IF NOT EXISTS (SELECT 1 FROM sale_delete_unlock WHERE sale_id = OLD.sale_id) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sale_items is append-only'; END IF; END;
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments FOR EACH ROW BEGIN IF OLD.sale_id IS NULL OR NOT EXISTS (SELECT 1 FROM sale_delete_unlock WHERE sale_id = OLD.sale_id) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payments is append-only'; END IF; END;
CREATE TRIGGER returns_no_delete BEFORE DELETE ON returns FOR EACH ROW BEGIN IF NOT EXISTS (SELECT 1 FROM sale_delete_unlock WHERE sale_id = OLD.sale_id) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'returns is append-only'; END IF; END;
CREATE TRIGGER return_items_no_delete BEFORE DELETE ON return_items FOR EACH ROW BEGIN IF NOT EXISTS (SELECT 1 FROM returns r JOIN sale_delete_unlock u ON u.sale_id = r.sale_id WHERE r.id = OLD.return_id) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'return_items is append-only'; END IF; END;
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements FOR EACH ROW BEGIN IF NOT COALESCE( (OLD.ref_type IN ('sale', 'void') AND EXISTS (SELECT 1 FROM sale_delete_unlock WHERE sale_id = OLD.ref_id)) OR (OLD.ref_type = 'return' AND EXISTS (SELECT 1 FROM returns r JOIN sale_delete_unlock u ON u.sale_id = r.sale_id WHERE r.id = OLD.ref_id)), 0) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stock_movements is append-only'; END IF; END;
CREATE TRIGGER sync_sales_ai AFTER INSERT ON sales FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('sales', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_sales_au AFTER UPDATE ON sales FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('sales', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_sales_ad AFTER DELETE ON sales FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('sales', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_sale_items_ai AFTER INSERT ON sale_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('sale_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_sale_items_au AFTER UPDATE ON sale_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('sale_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_sale_items_ad AFTER DELETE ON sale_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('sale_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_payments_ai AFTER INSERT ON payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_payments_au AFTER UPDATE ON payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_payments_ad AFTER DELETE ON payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('payments', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_stock_movements_ai AFTER INSERT ON stock_movements FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_movements', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_stock_movements_au AFTER UPDATE ON stock_movements FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_movements', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_stock_movements_ad AFTER DELETE ON stock_movements FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_movements', OLD.id, 'd'); END IF; END;
CREATE TRIGGER wallet_entries_no_update BEFORE UPDATE ON wallet_entries FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_entries is append-only'; END;
CREATE TRIGGER wallet_entries_no_delete BEFORE DELETE ON wallet_entries FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_entries is append-only'; END;
CREATE TRIGGER wallet_counts_no_update BEFORE UPDATE ON wallet_counts FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_counts is append-only'; END;
CREATE TRIGGER wallet_counts_no_delete BEFORE DELETE ON wallet_counts FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_counts is append-only'; END;
CREATE TRIGGER register_balances_closed_immutable BEFORE UPDATE ON register_balances FOR EACH ROW BEGIN IF (SELECT status FROM register_sessions WHERE id = OLD.session_id) = 'closed' AND NOT EXISTS (SELECT 1 FROM sale_delete_unlock) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a closed register session cannot be changed'; END IF; END;
CREATE TRIGGER sync_returns_ai AFTER INSERT ON returns FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('returns', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_returns_au AFTER UPDATE ON returns FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('returns', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_returns_ad AFTER DELETE ON returns FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('returns', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_return_items_ai AFTER INSERT ON return_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('return_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_return_items_au AFTER UPDATE ON return_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('return_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_return_items_ad AFTER DELETE ON return_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('return_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_customer_payments_ai AFTER INSERT ON customer_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('customer_payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_customer_payments_au AFTER UPDATE ON customer_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('customer_payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_customer_payments_ad AFTER DELETE ON customer_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('customer_payments', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_register_sessions_ai AFTER INSERT ON register_sessions FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_sessions', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_register_sessions_au AFTER UPDATE ON register_sessions FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_sessions', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_register_sessions_ad AFTER DELETE ON register_sessions FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_sessions', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_register_balances_ai AFTER INSERT ON register_balances FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_balances', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_register_balances_au AFTER UPDATE ON register_balances FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_balances', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_register_balances_ad AFTER DELETE ON register_balances FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_balances', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_register_movements_ai AFTER INSERT ON register_movements FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_movements', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_register_movements_au AFTER UPDATE ON register_movements FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_movements', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_register_movements_ad AFTER DELETE ON register_movements FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('register_movements', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_expenses_ai AFTER INSERT ON expenses FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('expenses', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_expenses_au AFTER UPDATE ON expenses FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('expenses', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_expenses_ad AFTER DELETE ON expenses FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('expenses', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_expense_categories_ai AFTER INSERT ON expense_categories FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('expense_categories', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_expense_categories_au AFTER UPDATE ON expense_categories FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('expense_categories', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_expense_categories_ad AFTER DELETE ON expense_categories FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('expense_categories', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_purchases_ai AFTER INSERT ON purchases FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchases', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_purchases_au AFTER UPDATE ON purchases FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchases', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_purchases_ad AFTER DELETE ON purchases FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchases', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_purchase_items_ai AFTER INSERT ON purchase_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchase_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_purchase_items_au AFTER UPDATE ON purchase_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchase_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_purchase_items_ad AFTER DELETE ON purchase_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchase_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_purchase_payments_ai AFTER INSERT ON purchase_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchase_payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_purchase_payments_au AFTER UPDATE ON purchase_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchase_payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_purchase_payments_ad AFTER DELETE ON purchase_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('purchase_payments', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_wallet_entries_ai AFTER INSERT ON wallet_entries FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('wallet_entries', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_wallet_entries_au AFTER UPDATE ON wallet_entries FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('wallet_entries', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_wallet_entries_ad AFTER DELETE ON wallet_entries FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('wallet_entries', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_wallet_counts_ai AFTER INSERT ON wallet_counts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('wallet_counts', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_wallet_counts_au AFTER UPDATE ON wallet_counts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('wallet_counts', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_wallet_counts_ad AFTER DELETE ON wallet_counts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('wallet_counts', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_service_sales_ai AFTER INSERT ON service_sales FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('service_sales', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_service_sales_au AFTER UPDATE ON service_sales FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('service_sales', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_service_sales_ad AFTER DELETE ON service_sales FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('service_sales', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_service_categories_ai AFTER INSERT ON service_categories FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('service_categories', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_service_categories_au AFTER UPDATE ON service_categories FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('service_categories', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_service_categories_ad AFTER DELETE ON service_categories FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('service_categories', OLD.id, 'd'); END IF; END;
CREATE TRIGGER shipments_no_update BEFORE UPDATE ON shipments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'shipments is append-only'; END;
CREATE TRIGGER shipments_no_delete BEFORE DELETE ON shipments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'shipments is append-only'; END;
CREATE TRIGGER shipment_items_no_update BEFORE UPDATE ON shipment_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'shipment_items is append-only'; END;
CREATE TRIGGER shipment_items_no_delete BEFORE DELETE ON shipment_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'shipment_items is append-only'; END;
CREATE TRIGGER receipts_no_update BEFORE UPDATE ON receipts FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'receipts is append-only'; END;
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'receipts is append-only'; END;
CREATE TRIGGER receipt_items_no_update BEFORE UPDATE ON receipt_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'receipt_items is append-only'; END;
CREATE TRIGGER receipt_items_no_delete BEFORE DELETE ON receipt_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'receipt_items is append-only'; END;
CREATE TRIGGER sync_shipments_ai AFTER INSERT ON shipments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('shipments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_shipments_au AFTER UPDATE ON shipments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('shipments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_shipments_ad AFTER DELETE ON shipments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('shipments', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_shipment_items_ai AFTER INSERT ON shipment_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('shipment_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_shipment_items_au AFTER UPDATE ON shipment_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('shipment_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_shipment_items_ad AFTER DELETE ON shipment_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('shipment_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_receipts_ai AFTER INSERT ON receipts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('receipts', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_receipts_au AFTER UPDATE ON receipts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('receipts', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_receipts_ad AFTER DELETE ON receipts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('receipts', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_receipt_items_ai AFTER INSERT ON receipt_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('receipt_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_receipt_items_au AFTER UPDATE ON receipt_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('receipt_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_receipt_items_ad AFTER DELETE ON receipt_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('receipt_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER stock_requests_no_update BEFORE UPDATE ON stock_requests FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stock_requests is append-only'; END;
CREATE TRIGGER stock_requests_no_delete BEFORE DELETE ON stock_requests FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stock_requests is append-only'; END;
CREATE TRIGGER stock_request_items_no_update BEFORE UPDATE ON stock_request_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stock_request_items is append-only'; END;
CREATE TRIGGER stock_request_items_no_delete BEFORE DELETE ON stock_request_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stock_request_items is append-only'; END;
CREATE TRIGGER pick_results_no_update BEFORE UPDATE ON pick_results FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pick_results is append-only'; END;
CREATE TRIGGER pick_results_no_delete BEFORE DELETE ON pick_results FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pick_results is append-only'; END;
CREATE TRIGGER pick_result_items_no_update BEFORE UPDATE ON pick_result_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pick_result_items is append-only'; END;
CREATE TRIGGER pick_result_items_no_delete BEFORE DELETE ON pick_result_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pick_result_items is append-only'; END;
CREATE TRIGGER sync_stock_requests_ai AFTER INSERT ON stock_requests FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_requests', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_stock_requests_au AFTER UPDATE ON stock_requests FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_requests', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_stock_requests_ad AFTER DELETE ON stock_requests FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_requests', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_stock_request_items_ai AFTER INSERT ON stock_request_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_request_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_stock_request_items_au AFTER UPDATE ON stock_request_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_request_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_stock_request_items_ad AFTER DELETE ON stock_request_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('stock_request_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_pick_results_ai AFTER INSERT ON pick_results FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('pick_results', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_pick_results_au AFTER UPDATE ON pick_results FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('pick_results', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_pick_results_ad AFTER DELETE ON pick_results FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('pick_results', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_pick_result_items_ai AFTER INSERT ON pick_result_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('pick_result_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_pick_result_items_au AFTER UPDATE ON pick_result_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('pick_result_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_pick_result_items_ad AFTER DELETE ON pick_result_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('pick_result_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER po_receipts_no_update BEFORE UPDATE ON po_receipts FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'po_receipts is append-only'; END;
CREATE TRIGGER po_receipts_no_delete BEFORE DELETE ON po_receipts FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'po_receipts is append-only'; END;
CREATE TRIGGER po_receipt_items_no_update BEFORE UPDATE ON po_receipt_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'po_receipt_items is append-only'; END;
CREATE TRIGGER po_receipt_items_no_delete BEFORE DELETE ON po_receipt_items FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'po_receipt_items is append-only'; END;
CREATE TRIGGER sync_po_receipts_ai AFTER INSERT ON po_receipts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('po_receipts', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_po_receipts_au AFTER UPDATE ON po_receipts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('po_receipts', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_po_receipts_ad AFTER DELETE ON po_receipts FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('po_receipts', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_po_receipt_items_ai AFTER INSERT ON po_receipt_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('po_receipt_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_po_receipt_items_au AFTER UPDATE ON po_receipt_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('po_receipt_items', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_po_receipt_items_ad AFTER DELETE ON po_receipt_items FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('po_receipt_items', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_customers_ai AFTER INSERT ON customers FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('customers', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_customers_au AFTER UPDATE ON customers FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('customers', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_customers_ad AFTER DELETE ON customers FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('customers', OLD.id, 'd'); END IF; END;
CREATE TRIGGER chain_payments_no_update BEFORE UPDATE ON chain_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'chain_payments is append-only'; END;
CREATE TRIGGER chain_payments_no_delete BEFORE DELETE ON chain_payments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'chain_payments is append-only'; END;
CREATE TRIGGER payment_order_results_no_update BEFORE UPDATE ON payment_order_results FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payment_order_results is append-only'; END;
CREATE TRIGGER payment_order_results_no_delete BEFORE DELETE ON payment_order_results FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payment_order_results is append-only'; END;
CREATE TRIGGER sync_chain_payments_ai AFTER INSERT ON chain_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('chain_payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_chain_payments_au AFTER UPDATE ON chain_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('chain_payments', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_chain_payments_ad AFTER DELETE ON chain_payments FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('chain_payments', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sync_payment_order_results_ai AFTER INSERT ON payment_order_results FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('payment_order_results', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_payment_order_results_au AFTER UPDATE ON payment_order_results FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('payment_order_results', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_payment_order_results_ad AFTER DELETE ON payment_order_results FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('payment_order_results', OLD.id, 'd'); END IF; END;
CREATE TRIGGER attendance_punches_no_update BEFORE UPDATE ON attendance_punches FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'attendance_punches is append-only'; END;
CREATE TRIGGER attendance_punches_no_delete BEFORE DELETE ON attendance_punches FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'attendance_punches is append-only'; END;
CREATE TRIGGER sync_attendance_punches_ai AFTER INSERT ON attendance_punches FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('attendance_punches', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_attendance_punches_au AFTER UPDATE ON attendance_punches FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('attendance_punches', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_attendance_punches_ad AFTER DELETE ON attendance_punches FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('attendance_punches', OLD.id, 'd'); END IF; END;
CREATE TRIGGER order_fulfilment_no_update BEFORE UPDATE ON order_fulfilment FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'order_fulfilment is append-only'; END;
CREATE TRIGGER order_fulfilment_no_delete BEFORE DELETE ON order_fulfilment FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'order_fulfilment is append-only'; END;
CREATE TRIGGER sync_order_fulfilment_ai AFTER INSERT ON order_fulfilment FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('order_fulfilment', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_order_fulfilment_au AFTER UPDATE ON order_fulfilment FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('order_fulfilment', NEW.id, 'u'); END IF; END;
CREATE TRIGGER sync_order_fulfilment_ad AFTER DELETE ON order_fulfilment FOR EACH ROW BEGIN IF (SELECT capture FROM sync_control WHERE id = 1) = 1 THEN INSERT INTO sync_outbox (tbl, pk, op) VALUES ('order_fulfilment', OLD.id, 'd'); END IF; END;
CREATE TRIGGER sales_session_must_be_open BEFORE INSERT ON sales FOR EACH ROW BEGIN IF NEW.session_id IS NOT NULL AND (SELECT status FROM register_sessions WHERE id = NEW.session_id) <> 'open' AND COALESCE((SELECT restore_state FROM sync_control WHERE id = 1), '') <> 'running' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REGISTER_CLOSED'; END IF; END;

INSERT INTO counters (name, value) VALUES ('service_ref', 5002);
INSERT INTO branches (id, code, name, active, created_at, kind) VALUES (1, 'B1', 'Main branch', 1, (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), 'sale');
INSERT INTO terminals (id, branch_id, warehouse_id, code, name, token_hash, enrol_hash, enrol_expires_at, enrolled_at, active, created_at, print_mode, agent_token_hash, agent_enrol_hash, agent_enrol_expires_at, agent_seen_at) VALUES (1, 1, NULL, 'T1', 'Till 1', NULL, NULL, NULL, NULL, 1, (CONCAT(SUBSTRING(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 1, 23), 'Z')), 'server', NULL, NULL, NULL, NULL);
INSERT INTO sync_control (id, capture, last_push_at, down_cursor, catalog_hq_url, instance_id, restore_state, restore_progress, restore_error) VALUES (1, 0, NULL, 0, NULL, NULL, NULL, NULL, NULL);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('returns', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('return_items', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('customer_payments', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('register_sessions', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('register_balances', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('register_movements', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('expenses', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('expense_categories', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('purchases', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('purchase_items', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('purchase_payments', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('wallet_entries', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('wallet_counts', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('service_sales', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('service_categories', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('shipments', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('shipment_items', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('receipts', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('receipt_items', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('stock_requests', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('stock_request_items', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('pick_results', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('pick_result_items', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('po_receipts', 0, 0, 0);
INSERT INTO sync_snapshot (tbl, upto, next_pk, done) VALUES ('po_receipt_items', 0, 0, 0);
