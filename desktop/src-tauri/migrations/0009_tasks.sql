-- Tasks: what a session was spent on. At most 4 open (unticked) at a time, enforced by the inserts
-- in src/lib/db.ts. Ticked ones stay, with their hours. Same name (any case) = same colour.
CREATE TABLE tasks (
  id      INTEGER PRIMARY KEY,
  name    TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  note    TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 60),
  color   INTEGER NOT NULL,  -- index into TASK_COLORS (src/lib/tasks.ts)
  made_ms INTEGER NOT NULL,
  done_ms INTEGER            -- NULL = open
);
-- NULL = untagged. Deleting a task makes its time untagged (db.ts deleteTask).
ALTER TABLE sessions ADD COLUMN task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL;
CREATE INDEX sessions_task ON sessions(task_id);
