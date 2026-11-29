-- Update safety (docs/07 §5): which software and sync protocol each branch runs, as it last told HQ (headers on every call). Written only when the
-- branch's answer changes (so a ping every few seconds does not write), read by monitoring to show a branch that needs upgrading.
ALTER TABLE branches ADD COLUMN app_version TEXT;
ALTER TABLE branches ADD COLUMN sync_protocol INTEGER;
ALTER TABLE branches ADD COLUMN version_at TEXT;
