"""Shared-directory bridge to the Windows host local-path daemon.

The Octop backend runs in a Linux container and cannot call Win32 APIs
directly. Both sides share ``~/.octop/host-bridge`` through the bind mount
(``octop-data`` on the Windows host, ``/data/.octop`` in the container).
The host daemon polls ``requests/*.json`` and launches Explorer, then writes
``results/<id>.json``. No inbound network port is required.
"""

from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path
from typing import Any

from octop.infra.utils.paths import PathLayout

BRIDGE_DIRNAME = "host-bridge"
HEARTBEAT_MAX_AGE = 15.0
RESULT_TIMEOUT = 8.0
POLL_INTERVAL = 0.15
MAX_PATH_LENGTH = 4096


class HostBridgeOfflineError(RuntimeError):
    """The host daemon is not installed or has stopped."""


class HostBridgeTimeoutError(RuntimeError):
    """The host daemon did not acknowledge the request in time."""


def bridge_dir() -> Path:
    return PathLayout.from_env().root / BRIDGE_DIRNAME


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _heartbeat_ok(base: Path) -> bool:
    heartbeat = base / "daemon.json"
    if not heartbeat.is_file():
        return False
    try:
        payload = json.loads(heartbeat.read_text(encoding="utf-8-sig"))
        ts = float(payload.get("ts", 0))
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        return False
    return time.time() - ts <= HEARTBEAT_MAX_AGE


def normalize_local_path(raw: str) -> str:
    value = raw.strip()
    if len(value) >= 2 and (
        (value.startswith('"') and value.endswith('"'))
        or (value.startswith("'") and value.endswith("'"))
    ):
        value = value[1:-1].strip()
    if not value:
        raise ValueError("请输入有效的本地路径")
    if len(value) > MAX_PATH_LENGTH:
        raise ValueError("路径过长")
    if '"' in value or any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise ValueError("路径包含非法字符")
    return value


def request_open_local_path(
    raw_path: str,
    *,
    base: Path | None = None,
    timeout: float = RESULT_TIMEOUT,
) -> dict[str, Any]:
    """Submit a path to the host bridge and wait for Explorer launch result."""
    path = normalize_local_path(raw_path)
    root = base or bridge_dir()
    requests_dir = root / "requests"
    results_dir = root / "results"
    if not _heartbeat_ok(root):
        raise HostBridgeOfflineError(
            "宿主机桥接服务未运行，请先执行 octop-local-open/install-host-bridge.ps1"
        )
    requests_dir.mkdir(parents=True, exist_ok=True)
    results_dir.mkdir(parents=True, exist_ok=True)

    request_id = uuid.uuid4().hex
    _atomic_write_json(
        requests_dir / f"{request_id}.json",
        {"id": request_id, "path": path},
    )
    result_file = results_dir / f"{request_id}.json"
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if result_file.is_file():
            try:
                data = json.loads(result_file.read_text(encoding="utf-8-sig"))
            except (OSError, ValueError, json.JSONDecodeError) as exc:
                raise HostBridgeTimeoutError(f"桥接结果读取失败：{exc}") from exc
            return data
        time.sleep(POLL_INTERVAL)
    raise HostBridgeTimeoutError("宿主机桥接响应超时")
