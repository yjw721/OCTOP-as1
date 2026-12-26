-- Schema v33: user-scoped conversation groups (project grouping).
-- Groups are global per user and shared across agents/teams. A thread belongs
-- to at most one group. Deleting a group nulls threads.project_id (never deletes
-- threads) — enforced in the repo layer because SQLite ALTER cannot add an
-- ON DELETE SET NULL foreign key to an existing table.

CREATE TABLE IF NOT EXISTS chat_projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  TEXT NOT NULL UNIQUE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE(user_id, name)
);
CREATE INDEX IF NOT EXISTS idx_chat_projects_user ON chat_projects(user_id, updated_at DESC);

ALTER TABLE threads ADD COLUMN project_id TEXT;
CREATE INDEX IF NOT EXISTS idx_threads_project ON threads(project_id);

UPDATE _schema_version SET version = 33;
