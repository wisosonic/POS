-- Replacing a lost branch server: the history comes back from HQ (docs/24-restore-from-hq.md).
--   instance_id       the identity of THIS database: a random id made the first time it runs and sent to HQ with every call. HQ refuses facts from a branch whose id
--                     differs from the one it knows, because a replacement database starting again at sale 1 would overwrite HQ's copy of the old sales. A database
--                     put back from a backup gets a NEW id (the restore tool clears it), so HQ notices it is not the one it knew.
--   restore_state     NULL      = normal
--                     'blocked' = HQ does not recognise this database (a different one connected): nothing is sent and nothing is recorded until an admin
--                                 replaces the server at HQ
--                     'pending' = connected with a replacement code: this fresh database is to be restored from HQ before it does anything else
--                     'running' = the restore has started (rows are being put back with their original ids)
--                     'failed'  = it cannot be completed (the database was not fresh, or HQ's figures did not match what was put back): final for this database,
--                                 because the history tables are append-only and cannot be cleaned
--   restore_progress  where the restore got to, as JSON, so a stop continues instead of starting again
--   restore_error     why it failed, in words
ALTER TABLE sync_control ADD COLUMN instance_id TEXT;
ALTER TABLE sync_control ADD COLUMN restore_state TEXT CHECK (restore_state IS NULL OR restore_state IN ('blocked', 'pending', 'running', 'failed'));
ALTER TABLE sync_control ADD COLUMN restore_progress TEXT;
ALTER TABLE sync_control ADD COLUMN restore_error TEXT;

-- No sale may be recorded against a closed register session (as before) EXCEPT while a restore is putting HQ's history back: the sales of a session that
-- was closed long ago are exactly what is being restored. Nothing else changes, and the exception is off the moment the restore ends.
DROP TRIGGER sales_session_must_be_open;
CREATE TRIGGER sales_session_must_be_open BEFORE INSERT ON sales
WHEN NEW.session_id IS NOT NULL
  AND (SELECT status FROM register_sessions WHERE id = NEW.session_id) <> 'open'
  AND COALESCE((SELECT restore_state FROM sync_control WHERE id = 1), '') <> 'running'
BEGIN SELECT RAISE(ABORT, 'REGISTER_CLOSED'); END;
