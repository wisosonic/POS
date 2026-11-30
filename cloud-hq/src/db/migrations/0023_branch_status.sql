-- The owner's live board (docs/21-till-and-branch-activity.md): the latest status report each branch sent (its tills, today's figures, its backup). One row per branch, replaced
-- by every report: HQ shows what is going on now, with the report's age, and keeps no history of it. The report is JSON, already checked when it arrived.
CREATE TABLE branch_status (
  branch_id   INTEGER PRIMARY KEY REFERENCES branches (id),
  reported_at TEXT NOT NULL,
  body        TEXT NOT NULL
);
