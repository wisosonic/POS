-- The address alert messages go to, when an admin sets it on the HQ screen instead of in the settings file (docs/17 §5a). One row. The address is a secret (it
-- usually carries a key): it is never returned, logged or audited; the screen shows only its host. A row here wins over ALERT_WEBHOOK_URL.
CREATE TABLE alert_channel (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  url TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('json', 'text')),
  updated_at TEXT NOT NULL
);
