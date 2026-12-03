-- A branch asks to join the chain (docs/12 §26). The branch's setup wizard sends a request; an HQ admin accepts or declines it on the Branches page.
-- Nothing here is synced: it is HQ's own record. The request carries a secret the BRANCH made; HQ keeps only its hash. When an admin accepts, that
-- hash becomes the branch's token hash, so the branch's own secret becomes its sync token and no credential ever travels from HQ to the branch.
CREATE TABLE branch_requests (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  secret_hash    TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  kind_wanted    TEXT NOT NULL CHECK (kind_wanted IN ('sale', 'stock')),
  code_wanted    TEXT,
  note           TEXT,
  from_addr      TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  created_at     TEXT NOT NULL,
  decided_at     TEXT,
  decided_by     TEXT,
  decline_reason TEXT,
  branch_id      INTEGER REFERENCES branches (id)
);
CREATE INDEX branch_requests_status ON branch_requests (status, id);
