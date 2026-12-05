-- Owner alerts (docs/17 §5a, QUESTIONS #33 option B). The watcher looks at the chain's health every minute and keeps one row per problem that
-- is going on: a problem has to last a grace period before anyone is told (a branch that restarts is not an alarm), is repeated now and then
-- while it lasts, and is announced again when it is over. Rows are only ever ADDED and then closed (`resolved_at`), never edited otherwise.
--   key              what the problem is about: 'hq:BACKUP_STALE', 'branch:3:SILENT'. At most one UNRESOLVED row per key.
--   opened_at        when the grace period passed and it became an alert (NULL: still being watched, nobody is told)
--   sent_at          the last time the owner was successfully told it is going on (NULL: not yet; retried each minute)
--   resolved_at      when it stopped
--   resolved_sent_at when the owner was told it stopped (NULL while it is not sent; only for alerts that were opened)
CREATE TABLE alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  code TEXT NOT NULL,
  branch_id INTEGER REFERENCES branches (id),
  label TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  opened_at TEXT,
  sent_at TEXT,
  resolved_at TEXT,
  resolved_sent_at TEXT
);
CREATE UNIQUE INDEX ux_alerts_unresolved ON alerts (key) WHERE resolved_at IS NULL;
CREATE INDEX ix_alerts_resolved ON alerts (resolved_at);
