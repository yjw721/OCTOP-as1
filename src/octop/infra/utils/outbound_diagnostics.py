"""Outbound connectivity diagnostics for hosts behind a firewall whitelist.

Self-hosted Octop images ship an egress whitelist (``deploy/docker/
firewall-init.sh``). It resolves every allowed host to its A records and
REJECTs everything else with ``icmp-port-unreachable``. From the outside
that is indistinguishable from "the internet is down":

* httpx raises ``ConnectError`` / ``ConnectTimeout``
* the UI shows ``Connection refused (Errno 111)`` or a bare
  ``Failed to fetch``
* the backend reports "连接模型服务超时或网络异常"

This module turns that into an actionable answer by probing each configured
endpoint and classifying the failure:

``reachable``
    TCP connect succeeded — the host is allowed by the egress policy.
``blocked_by_firewall``
    The connection was refused *instantly* (sub-second) with
    ``ECONNREFUSED``. The only component that answers that way is the
    whitelist's trailing REJECT rule, so the endpoint exists but is not on
    the allow list.
``dns_failure``
    The hostname did not resolve at all.
``timed_out``
    The SYN went unanswered — packets are being dropped rather than
    rejected.
``unreachable``
    Any other transport error.

The distinction matters: ``blocked_by_firewall`` is fixed by adding the host
to the allow list, while ``timed_out`` points at a routing/firewall problem
outside Octop's control.
"""

from __future__ import annotations

import asyncio
import errno
import socket
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

# A refused connection comes back in well under a second; anything slower is
# a timeout, not a policy rejection.
_FIREWALL_REFUSAL_MAX_S = 1.0
_CONNECT_TIMEOUT_S = 5.0


@dataclass
class EndpointResult:
    """Outcome of a single endpoint probe."""

    label: str
    url: str
    host: str
    port: int
    status: str
    latency_ms: int | None = None
    detail: str = ""
    resolved_ips: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "url": self.url,
            "host": self.host,
            "port": self.port,
            "status": self.status,
            "latency_ms": self.latency_ms,
            "detail": self.detail,
            "resolved_ips": list(self.resolved_ips),
        }


def _normalize_endpoint(url: str) -> tuple[str, int]:
    """Return ``(host, port)`` for a URL, defaulting to the HTTPS port."""
    raw = (url or "").strip()
    if not raw:
        return "", 443
    if "://" not in raw:
        raw = "https://" + raw
    parsed = urlparse(raw)
    host = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    return host, port


def _resolve(host: str) -> list[str]:
    try:
        infos = socket.getaddrinfo(host, None, socket.AF_INET, socket.SOCK_STREAM)
    except OSError:
        return []
    seen: list[str] = []
    for info in infos:
        ip = info[4][0]
        if ip not in seen:
            seen.append(ip)
    return seen


def _contains_refusal(exc: BaseException) -> bool:
    """True when any error in the chain is a connection refusal.

    ``asyncio.open_connection`` tries every resolved address and folds the
    per-address failures into a single ``OSError`` whose ``errno`` is
    ``None`` and which carries no ``exceptions`` attribute — the individual
    refusals only survive in the message text ("Multiple exceptions:
    [Errno 111] ..."). So the check has to walk the chain *and* read the
    message.
    """
    seen: set[int] = set()
    stack: list[BaseException] = [exc]
    while stack:
        current = stack.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        if isinstance(current, ConnectionRefusedError):
            return True
        if getattr(current, "errno", None) == errno.ECONNREFUSED:
            return True
        nested = getattr(current, "exceptions", None)
        if nested:
            stack.extend(nested)
        if current.__cause__ is not None:
            stack.append(current.__cause__)
        if current.__context__ is not None:
            stack.append(current.__context__)
    text = str(exc)
    return "Errno 111" in text or "Connection refused" in text


def is_connection_refused(exc: BaseException) -> bool:
    """Public helper for classifying an immediate connection refusal.

    In the self-hosted secure image, an immediate refusal (Errno 111) is
    produced by the egress whitelist's REJECT rule rather than by the remote
    host, and should be reported to the user as an allow-list problem.
    """
    return _contains_refusal(exc)


async def _probe_one(label: str, url: str) -> EndpointResult:
    host, port = _normalize_endpoint(url)
    if not host:
        return EndpointResult(
            label=label,
            url=url,
            host="",
            port=port,
            status="invalid_url",
            detail="URL could not be parsed.",
        )

    ips = await asyncio.to_thread(_resolve, host)
    if not ips:
        return EndpointResult(
            label=label,
            url=url,
            host=host,
            port=port,
            status="dns_failure",
            detail=f"{host} did not resolve.",
        )

    started = time.perf_counter()
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port),
            timeout=_CONNECT_TIMEOUT_S,
        )
    except asyncio.TimeoutError:
        elapsed = time.perf_counter() - started
        return EndpointResult(
            label=label,
            url=url,
            host=host,
            port=port,
            status="timed_out",
            latency_ms=int(elapsed * 1000),
            detail=(
                f"Connection to {host}:{port} timed out after "
                f"{_CONNECT_TIMEOUT_S:.0f}s — packets are being dropped, "
                "not rejected. Check the host firewall / routing."
            ),
            resolved_ips=ips,
        )
    except ConnectionRefusedError:
        elapsed = time.perf_counter() - started
        status = (
            "blocked_by_firewall"
            if elapsed <= _FIREWALL_REFUSAL_MAX_S
            else "unreachable"
        )
        detail = (
            f"{host}:{port} refused the connection in {elapsed * 1000:.0f}ms. "
            "An immediate refusal is produced by the egress whitelist's "
            "REJECT rule — add this host to the allow list."
            if status == "blocked_by_firewall"
            else f"{host}:{port} refused the connection after {elapsed:.1f}s."
        )
        return EndpointResult(
            label=label,
            url=url,
            host=host,
            port=port,
            status=status,
            latency_ms=int(elapsed * 1000),
            detail=detail,
            resolved_ips=ips,
        )
    except OSError as exc:
        elapsed = time.perf_counter() - started
        # ``asyncio.open_connection`` tries every resolved address and
        # aggregates the failures into one OSError, so the individual
        # ConnectionRefusedError never reaches the ``except`` above.
        # An aggregated refusal is still the whitelist's REJECT rule, and it
        # still arrives instantly — so look for ECONNREFUSED anywhere in the
        # exception chain rather than only on the outermost error.
        refused = _contains_refusal(exc)
        status = (
            "blocked_by_firewall"
            if refused and elapsed <= _FIREWALL_REFUSAL_MAX_S
            else "unreachable"
        )
        detail = (
            f"{host}:{port} refused the connection in {elapsed * 1000:.0f}ms. "
            "An immediate refusal is produced by the egress whitelist's "
            "REJECT rule — add this host to the allow list."
            if status == "blocked_by_firewall"
            else f"{host}:{port}: {exc}"
        )
        return EndpointResult(
            label=label,
            url=url,
            host=host,
            port=port,
            status=status,
            latency_ms=int(elapsed * 1000),
            detail=detail,
            resolved_ips=ips,
        )

    elapsed = time.perf_counter() - started
    writer.close()
    try:
        await writer.wait_closed()
    except OSError:
        pass
    return EndpointResult(
        label=label,
        url=url,
        host=host,
        port=port,
        status="reachable",
        latency_ms=int(elapsed * 1000),
        detail=f"{host}:{port} accepted the connection.",
        resolved_ips=ips,
    )


async def probe_endpoints(
    endpoints: list[tuple[str, str]],
    *,
    concurrency: int = 8,
) -> list[EndpointResult]:
    """Probe ``(label, url)`` pairs concurrently and return their results."""
    if not endpoints:
        return []
    semaphore = asyncio.Semaphore(max(1, concurrency))

    async def guarded(label: str, url: str) -> EndpointResult:
        async with semaphore:
            return await _probe_one(label, url)

    results = await asyncio.gather(
        *(guarded(label, url) for label, url in endpoints),
        return_exceptions=True,
    )
    out: list[EndpointResult] = []
    for (label, url), result in zip(endpoints, results, strict=True):
        if isinstance(result, EndpointResult):
            out.append(result)
        else:
            out.append(
                EndpointResult(
                    label=label,
                    url=url,
                    host="",
                    port=0,
                    status="unreachable",
                    detail=f"{type(result).__name__}: {result}",
                )
            )
    return out


def configured_provider_endpoints(db_path: str) -> list[tuple[str, str]]:
    """Return ``(label, base_url)`` for every enabled provider in the Octop DB.

    The database is opened through a private copy because the live file is
    held in WAL mode by the running Octop process, and a direct read-only
    connect would try to create the sidecar files and fail.
    """
    import os
    import shutil
    import sqlite3
    import tempfile

    if not os.path.exists(db_path):
        return []

    conn = None
    tmp_dir = ""
    try:
        tmp_dir = tempfile.mkdtemp(prefix="octop-diag-")
        target = os.path.join(tmp_dir, "octop.db")
        for ext in ("", "-wal", "-shm"):
            src = db_path + ext
            if os.path.exists(src):
                shutil.copy2(src, target + ext)
        conn = sqlite3.connect(target, timeout=3)
    except Exception:
        conn = None

    if conn is None:
        try:
            conn = sqlite3.connect(f"file:{db_path}?immutable=1", uri=True, timeout=3)
        except Exception:
            conn = None

    if conn is None:
        if tmp_dir:
            shutil.rmtree(tmp_dir, ignore_errors=True)
        return []

    endpoints: list[tuple[str, str]] = []
    try:
        rows = conn.execute(
            "SELECT name, base_url FROM providers "
            "WHERE enabled = 1 AND base_url IS NOT NULL"
        ).fetchall()
        for name, base_url in rows:
            url = (base_url or "").strip()
            if not url:
                continue
            endpoints.append((str(name), url))
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass
        if tmp_dir:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    return endpoints
