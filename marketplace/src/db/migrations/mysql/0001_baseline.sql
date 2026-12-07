-- The MySQL / MariaDB baseline: everything SQLite migrations 0001 to 0001 build, in one file (docs/25-database-engines.md).
-- Made by scripts/gen-schema.mjs from the SQLite migrations; migrations after 0001 are written by hand for each engine.

CREATE TABLE customers (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  phone LONGTEXT NOT NULL,
  phone_key VARCHAR(255) NOT NULL UNIQUE,
  name LONGTEXT NOT NULL,
  password_hash LONGTEXT NOT NULL,
  failed_logins BIGINT NOT NULL DEFAULT 0,
  locked_until LONGTEXT,
  created_at LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE customer_sessions (
  token_hash VARCHAR(255) PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  created_at LONGTEXT NOT NULL,
  expires_at LONGTEXT NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE addresses (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  label LONGTEXT NOT NULL,
  zone_id BIGINT,
  text LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE hq_link (
  id BIGINT NOT NULL PRIMARY KEY,
  hq_url LONGTEXT,
  token LONGTEXT,
  CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE catalog_meta (
  id BIGINT NOT NULL PRIMARY KEY,
  rate_lbp_per_usd BIGINT,
  lbp_rounding BIGINT,
  pulled_at LONGTEXT,
  attempted_at LONGTEXT,
  last_error LONGTEXT,
  CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE zones (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  branch_id BIGINT NOT NULL,
  fee_lbp BIGINT NOT NULL,
  min_order_lbp BIGINT NOT NULL,
  open BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE categories (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE products (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name LONGTEXT NOT NULL,
  price_minor BIGINT NOT NULL,
  currency LONGTEXT NOT NULL,
  category_id BIGINT,
  unit_name LONGTEXT,
  fractional BIGINT NOT NULL DEFAULT 0,
  image LONGTEXT,
  search LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE product_branch (
  product_id BIGINT NOT NULL,
  branch_id BIGINT NOT NULL,
  available_milli BIGINT NOT NULL DEFAULT 0,
  price_minor BIGINT,
  PRIMARY KEY (product_id, branch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE INDEX ix_customer_sessions_customer ON customer_sessions (customer_id);
CREATE INDEX ix_addresses_customer ON addresses (customer_id);
CREATE INDEX ix_products_category ON products (category_id);
CREATE INDEX ix_product_branch_branch ON product_branch (branch_id);


INSERT INTO hq_link (id, hq_url, token) VALUES (1, NULL, NULL);
INSERT INTO catalog_meta (id, rate_lbp_per_usd, lbp_rounding, pulled_at, attempted_at, last_error) VALUES (1, NULL, NULL, NULL, NULL, NULL);
