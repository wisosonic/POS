-- Branch staff that HQ owns (QUESTIONS #21 option C, docs/12 §36): the MANAGERS and ADMINS of the branches. Cashiers stay at each branch. The name of the
-- table is the branch's (`users`): the sync lists give a table the same name on both sides. HQ's own staff are in `hq_users`.
--   username          lower case, unique across the chain (a manager can work at several branches under one name)
--   password_hash     Argon2id, sent down to the branches the account is assigned to and never returned by any route
--   password_version  1, then +1 each time HQ resets the password: a branch replaces its hash only for a higher number
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager', 'admin')),
  password_hash TEXT NOT NULL,
  password_version INTEGER NOT NULL DEFAULT 1,
  must_reset_password INTEGER NOT NULL DEFAULT 1 CHECK (must_reset_password IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL
);
CREATE TABLE user_branches (
  user_id INTEGER NOT NULL REFERENCES users (id),
  branch_id INTEGER NOT NULL REFERENCES branches (id),
  PRIMARY KEY (user_id, branch_id)
);
CREATE INDEX ix_user_branches_branch ON user_branches (branch_id);
