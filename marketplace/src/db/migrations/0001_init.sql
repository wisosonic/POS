-- The online shop's own database (docs/22-marketplace.md). Customers and their addresses are kept here; orders live at HQ.
-- The catalog below is a READ COPY of what HQ publishes, replaced as a whole every time it is pulled.

-- A customer is one person by their phone key (digits with 961 in front). The password is an Argon2id hash.
CREATE TABLE customers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  phone         TEXT NOT NULL,
  phone_key     TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until  TEXT,
  created_at    TEXT NOT NULL
);

-- A sign-in. Only the hash of the token is stored.
CREATE TABLE customer_sessions (
  token_hash  TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers (id),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX ix_customer_sessions_customer ON customer_sessions (customer_id);

CREATE TABLE addresses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers (id),
  label       TEXT NOT NULL,
  zone_id     INTEGER,
  text        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX ix_addresses_customer ON addresses (customer_id);

-- The link to HQ: the token HQ gave this program (a one-time code is traded for it, docs/22 §3). Kept here, never returned by any route or logged.
CREATE TABLE hq_link (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  hq_url TEXT,
  token  TEXT
);
INSERT INTO hq_link (id) VALUES (1);

-- ---- the read copy of HQ's catalog (one row of meta, then the lists)
CREATE TABLE catalog_meta (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  rate_lbp_per_usd INTEGER,
  lbp_rounding   INTEGER,
  pulled_at      TEXT,
  attempted_at   TEXT,
  last_error     TEXT
);
INSERT INTO catalog_meta (id) VALUES (1);

CREATE TABLE zones (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  branch_id     INTEGER NOT NULL,
  fee_lbp       INTEGER NOT NULL,
  min_order_lbp INTEGER NOT NULL,
  open          INTEGER NOT NULL
);
CREATE TABLE categories (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE products (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  price_minor INTEGER NOT NULL,
  currency    TEXT NOT NULL,
  category_id INTEGER,
  unit_name   TEXT,
  fractional  INTEGER NOT NULL DEFAULT 0,
  image       TEXT,
  -- search text: the name in lower case
  search      TEXT NOT NULL
);
CREATE INDEX ix_products_category ON products (category_id);
-- what a branch can supply and its own price, per product (only where it differs / is above zero)
CREATE TABLE product_branch (
  product_id  INTEGER NOT NULL,
  branch_id   INTEGER NOT NULL,
  available_milli INTEGER NOT NULL DEFAULT 0,
  price_minor INTEGER,
  PRIMARY KEY (product_id, branch_id)
);
CREATE INDEX ix_product_branch_branch ON product_branch (branch_id);
