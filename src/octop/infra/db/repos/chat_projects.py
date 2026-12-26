"""User-scoped conversation groups (project grouping).

A group is global per user and may hold threads from any agent/team. A thread
belongs to at most one group. Deleting a group never deletes threads: the repo
nulls ``threads.project_id`` for that user's group in the same transaction.
"""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, insert_returning_id, map_rows, now_ts
from octop.infra.utils.ulid import new_short_id


@dataclass(frozen=True)
class ChatProjectRow:
    id: int
    project_id: str
    user_id: int
    name: str
    description: str
    color: str
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> ChatProjectRow:
        keys = row.keys()
        description = str(row["description"]).strip() if "description" in keys else ""
        color = str(row["color"]).strip() if "color" in keys else ""
        return cls(
            id=int(row["id"]),
            project_id=str(row["project_id"]),
            user_id=int(row["user_id"]),
            name=str(row["name"]),
            description=description,
            color=color,
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
        )


class ChatProjectRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def list_for_user(self, user_id: int) -> list[ChatProjectRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM chat_projects WHERE user_id = ? ORDER BY updated_at DESC, id DESC",
                (user_id,),
            ).fetchall()
        return map_rows(rows, ChatProjectRow)

    def get(self, project_id: str) -> ChatProjectRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM chat_projects WHERE project_id = ?",
                (project_id,),
            ).fetchone()
        return ChatProjectRow.from_row(row) if row else None

    def get_owned(self, project_id: str, user_id: int) -> ChatProjectRow | None:
        """Fetch a group only when it belongs to *user_id* (ownership check)."""
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM chat_projects WHERE project_id = ? AND user_id = ?",
                (project_id, user_id),
            ).fetchone()
        return ChatProjectRow.from_row(row) if row else None

    def get_by_name(self, user_id: int, name: str) -> ChatProjectRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM chat_projects WHERE user_id = ? AND name = ?",
                (user_id, name),
            ).fetchone()
        return ChatProjectRow.from_row(row) if row else None

    def create(
        self,
        *,
        user_id: int,
        name: str,
        description: str = "",
        color: str = "",
    ) -> ChatProjectRow:
        ts = now_ts()
        project_id = ""
        for _ in range(8):
            candidate = new_short_id()
            if self.get(candidate) is None:
                project_id = candidate
                break
        if not project_id:
            raise RuntimeError("failed to allocate unique chat project id")
        with self._db.transaction() as conn:
            insert_returning_id(
                conn,
                "INSERT INTO chat_projects("
                "project_id, user_id, name, description, color, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?)",
                (project_id, user_id, name, description, color, ts, ts),
            )
        row = self.get(project_id)
        if row is None:
            raise RuntimeError(f"chat project insert failed: {project_id}")
        return row

    def update(
        self,
        project_id: str,
        user_id: int,
        *,
        name: str | None = None,
        description: str | None = None,
        color: str | None = None,
    ) -> ChatProjectRow | None:
        """Update owned group; returns None when not found or not owned."""
        fields: list[str] = []
        params: list[object] = []
        if name is not None:
            fields.append("name = ?")
            params.append(name)
        if description is not None:
            fields.append("description = ?")
            params.append(description)
        if color is not None:
            fields.append("color = ?")
            params.append(color)
        if not fields:
            return self.get_owned(project_id, user_id)
        fields.append("updated_at = ?")
        params.append(now_ts())
        params.extend([project_id, user_id])
        with self._db.transaction() as conn:
            cur = conn.execute(
                f"UPDATE chat_projects SET {', '.join(fields)} "
                "WHERE project_id = ? AND user_id = ?",
                tuple(params),
            )
            if getattr(cur, "rowcount", 0) == 0:
                return None
        return self.get_owned(project_id, user_id)

    def delete(self, project_id: str, user_id: int) -> tuple[bool, int]:
        """Delete an owned group and unlink its threads (never delete threads).

        Returns ``(deleted, unlinked_thread_count)``. Both operations run in one
        transaction so a group can never be removed while its threads still
        reference it.
        """
        with self._db.transaction() as conn:
            owner = conn.execute(
                "SELECT id FROM chat_projects WHERE project_id = ? AND user_id = ?",
                (project_id, user_id),
            ).fetchone()
            if owner is None:
                return False, 0
            count = conn.execute(
                "SELECT COUNT(*) FROM threads WHERE project_id = ?",
                (project_id,),
            ).fetchone()
            unlinked = int(count[0]) if count else 0
            conn.execute("UPDATE threads SET project_id = NULL WHERE project_id = ?", (project_id,))
            cur = conn.execute(
                "DELETE FROM chat_projects WHERE project_id = ? AND user_id = ?",
                (project_id, user_id),
            )
            deleted = getattr(cur, "rowcount", 0) > 0
        return deleted, unlinked

    def thread_counts(self, user_id: int) -> dict[str, int]:
        """Return {project_id: thread_count} for the given user's groups."""
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT p.project_id AS pid, COUNT(t.thread_id) AS n "
                "FROM chat_projects p "
                "LEFT JOIN threads t ON t.project_id = p.project_id AND t.user_id = p.user_id "
                "WHERE p.user_id = ? GROUP BY p.project_id",
                (user_id,),
            ).fetchall()
        return {str(r["pid"]): int(r["n"]) for r in rows}

    def ungrouped_count(self, user_id: int) -> int:
        """Count the user's threads that are not in any group."""
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM threads WHERE user_id = ? "
                "AND (project_id IS NULL OR project_id = '')",
                (user_id,),
            ).fetchone()
        return int(row[0]) if row else 0
