-- Replacing a lost branch server (docs/24-restore-from-hq.md). A branch's database has an identity: a random instance id it makes the first time it runs
-- and sends with every call. HQ keeps the first one it sees and REFUSES facts from a branch whose id differs, because a replacement server that
-- starts again at sale 1 would otherwise overwrite HQ's copy of the old sales (HQ stores facts with an upsert by (branch_id, id)).
--   instance_id    the id HQ knows; NULL = none yet (every branch before this change): the first one it says is recorded
--   restore_state  NULL      = normal
--                  'needed'  = the database is not the one HQ knew (an older backup was restored, or a fresh install connected with a plain code):
--                              facts are refused until an admin replaces the server
--                  'pending' = an admin replaced the server: the next database to connect is restored from HQ, and facts are refused meanwhile
--                  'running' = that database has started its restore
-- A restore ends when the branch's own fingerprints equal HQ's mirror (the same comparison as the daily control).
ALTER TABLE branches ADD COLUMN instance_id TEXT;
ALTER TABLE branches ADD COLUMN restore_state TEXT CHECK (restore_state IS NULL OR restore_state IN ('needed', 'pending', 'running'));
ALTER TABLE branches ADD COLUMN restore_at TEXT;
