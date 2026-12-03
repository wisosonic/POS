-- This branch has asked HQ to let it join the chain (docs/12 §26). One row at most. No row = no request (a shop that works alone, or one that is already connected).
-- `secret` is the branch's OWN secret: HQ keeps only its hash, and once an admin accepts, this same secret becomes the branch's token (hq_link.branch_token).
-- It is a credential: used only by the sync code, NEVER returned by the API, logged or audited.
CREATE TABLE hq_request (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  hq_url         TEXT NOT NULL,
  request_id     INTEGER NOT NULL,
  secret         TEXT NOT NULL,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('sale', 'stock')),
  code_wanted    TEXT,
  note           TEXT,
  requested_by   INTEGER,
  requested_at   TEXT NOT NULL,
  -- pending: HQ has not answered. declined: HQ said no. failed: HQ said yes but this branch could not connect (last_error says why).
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'declined', 'failed')),
  decline_reason TEXT,
  checked_at     TEXT,
  last_error     TEXT
);
