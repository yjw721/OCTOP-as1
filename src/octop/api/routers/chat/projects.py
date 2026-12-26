"""Conversation project groups.

Groups are global per user and may hold threads from any agent/team. Every
route is user-scoped: a caller can only see and mutate their own groups and
their own threads. Deleting a group unlinks its threads (sets project_id=NULL)
but never deletes any conversation.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.errors import ErrorCode, OctopError

router = APIRouter(prefix="/chat-projects", tags=["chat"])


class ProjectCreateBody(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=500)
    color: str = Field(default="", max_length=32)


class ProjectPatchBody(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    description: str | None = Field(default=None, max_length=500)
    color: str | None = Field(default=None, max_length=32)


class AssignThreadBody(BaseModel):
    thread_id: str = Field(min_length=1, max_length=200)
    project_id: str | None = Field(
        default=None,
        max_length=64,
        description="Target group id; null moves the thread to ungrouped.",
    )


def _clean_name(raw: str) -> str:
    name = (raw or "").strip()
    if not name:
        raise OctopError(ErrorCode.FORBIDDEN, "project name is required", status=400)
    return name


def _require_owned_group(server: Any, project_id: str, user_id: int) -> Any:
    repo = server.services.chat_project_repo
    row = repo.get_owned(project_id, user_id)
    if row is None:
        raise OctopError(ErrorCode.NOT_FOUND, "project not found", status=404)
    return row


def _require_owned_thread(server: Any, thread_id: str, user_id: int) -> Any:
    row = server.services.thread_repo.get(thread_id)
    if row is None or row.user_id != user_id:
        raise OctopError(ErrorCode.NOT_FOUND, "thread not found", status=404)
    return row


@router.get("", summary="List conversation project groups")
async def list_projects(
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    repo = server.services.chat_project_repo
    rows = repo.list_for_user(user.id)
    counts = repo.thread_counts(user.id)
    return {
        "projects": [
            {
                "project_id": r.project_id,
                "name": r.name,
                "description": r.description,
                "color": r.color,
                "created_at": r.created_at,
                "updated_at": r.updated_at,
                "thread_count": counts.get(r.project_id, 0),
            }
            for r in rows
        ],
        "ungrouped_count": repo.ungrouped_count(user.id),
    }


@router.post("", status_code=201, summary="Create a project group")
async def create_project(
    body: ProjectCreateBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    name = _clean_name(body.name)
    repo = server.services.chat_project_repo
    if repo.get_by_name(user.id, name) is not None:
        raise OctopError(ErrorCode.FORBIDDEN, "project name already exists", status=409)
    row = repo.create(
        user_id=user.id,
        name=name,
        description=(body.description or "").strip(),
        color=(body.color or "").strip(),
    )
    return {
        "project_id": row.project_id,
        "name": row.name,
        "description": row.description,
        "color": row.color,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "thread_count": 0,
    }


@router.patch("/{project_id}", summary="Rename / edit a project group")
async def update_project(
    project_id: str,
    body: ProjectPatchBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _require_owned_group(server, project_id, user.id)
    repo = server.services.chat_project_repo
    name = _clean_name(body.name) if body.name is not None else None
    if name is not None:
        existing = repo.get_by_name(user.id, name)
        if existing is not None and existing.project_id != project_id:
            raise OctopError(ErrorCode.FORBIDDEN, "project name already exists", status=409)
    row = repo.update(
        project_id,
        user.id,
        name=name,
        description=body.description.strip() if body.description is not None else None,
        color=body.color.strip() if body.color is not None else None,
    )
    if row is None:
        raise OctopError(ErrorCode.NOT_FOUND, "project not found", status=404)
    counts = repo.thread_counts(user.id)
    return {
        "project_id": row.project_id,
        "name": row.name,
        "description": row.description,
        "color": row.color,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "thread_count": counts.get(row.project_id, 0),
    }


@router.delete("/{project_id}", summary="Delete a project group (threads are kept)")
async def delete_project(
    project_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _require_owned_group(server, project_id, user.id)
    deleted, unlinked = server.services.chat_project_repo.delete(project_id, user.id)
    if not deleted:
        raise OctopError(ErrorCode.NOT_FOUND, "project not found", status=404)
    return {"deleted": True, "project_id": project_id, "unlinked_threads": unlinked}


@router.post("/{project_id}/threads", summary="Assign a thread to a project group")
async def assign_thread(
    project_id: str,
    body: AssignThreadBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _require_owned_group(server, project_id, user.id)
    _require_owned_thread(server, body.thread_id, user.id)
    server.services.thread_repo.set_project(body.thread_id, project_id)
    return {"thread_id": body.thread_id, "project_id": project_id}


@router.delete(
    "/{project_id}/threads/{thread_id}", summary="Move a thread to ungrouped"
)
async def unassign_thread(
    project_id: str,
    thread_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _require_owned_group(server, project_id, user.id)
    _require_owned_thread(server, thread_id, user.id)
    server.services.thread_repo.set_project(thread_id, None)
    return {"thread_id": thread_id, "project_id": None}
