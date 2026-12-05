-- Managers and admins that HQ owns (QUESTIONS #21 option C, docs/12 §36). HQ sends the accounts of the people assigned to this branch; the branch keeps
-- its OWN user id for each (sales, registers and the audit log point at it) and HQ's id in `hq_id`.
--   hq_id             HQ's id for the account; NULL = made at this branch (every cashier, and the local break-glass admin)
--   password_version  the number HQ had when it last set the password (0 = never from HQ): a hash from HQ replaces the local one only if its number is
--                     higher, so a manager who changes their own password here keeps it until HQ resets it
ALTER TABLE users ADD COLUMN hq_id INTEGER;
ALTER TABLE users ADD COLUMN password_version INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX ux_users_hq ON users (hq_id) WHERE hq_id IS NOT NULL;
