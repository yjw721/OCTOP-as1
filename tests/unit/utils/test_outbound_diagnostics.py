"""Unit tests for outbound connectivity diagnostics (infra/utils/outbound_diagnostics.py)."""

from __future__ import annotations

import asyncio
import errno
import socket

import pytest

from octop.infra.utils.outbound_diagnostics import (
    _contains_refusal,
    _normalize_endpoint,
    configured_provider_endpoints,
    probe_endpoints,
)


def test_normalize_endpoint_adds_https_scheme() -> None:
    assert _normalize_endpoint("api.minimax.io") == ("api.minimax.io", 443)


def test_normalize_endpoint_keeps_explicit_port() -> None:
    assert _normalize_endpoint("http://127.0.0.1:11434/v1") == ("127.0.0.1", 11434)


def test_normalize_endpoint_handles_empty() -> None:
    assert _normalize_endpoint("") == ("", 443)


def test_contains_refusal_detects_direct_refusal() -> None:
    assert _contains_refusal(ConnectionRefusedError()) is True


def test_contains_refusal_detects_aggregated_refusal() -> None:
    """asyncio folds per-address failures into one OSError with errno=None."""
    aggregated = OSError(
        "Multiple exceptions: [Errno 111] Connect call failed ('10.0.0.1', 443)"
    )
    assert aggregated.errno is None
    assert _contains_refusal(aggregated) is True


def test_contains_refusal_detects_nested_cause() -> None:
    inner = ConnectionRefusedError()
    outer = OSError("connect failed")
    outer.__cause__ = inner
    assert _contains_refusal(outer) is True


def test_contains_refusal_ignores_other_errors() -> None:
    assert _contains_refusal(OSError(errno.ETIMEDOUT, "timed out")) is False


@pytest.mark.asyncio
async def test_probe_reports_unreachable_for_dead_port() -> None:
    """A closed port on localhost is refused instantly, not a timeout.

    The port is picked at run time: hard-coded low ports are not reliably
    closed on every platform (Windows may have a listener bound to port 9).
    """
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        dead_port = probe.getsockname()[1]
    # The socket is closed here, so nothing listens on that port any more.
    results = await probe_endpoints(
        [("closed", f"http://127.0.0.1:{dead_port}/v1")]
    )
    assert len(results) == 1
    assert results[0].status in {"blocked_by_firewall", "unreachable"}
    assert results[0].host == "127.0.0.1"
    assert results[0].port == dead_port


@pytest.mark.asyncio
async def test_probe_reports_dns_failure_for_bogus_host() -> None:
    results = await probe_endpoints(
        [("bogus", "https://octop-diagnostics.invalid/v1")]
    )
    assert results[0].status == "dns_failure"
    assert results[0].resolved_ips == []


@pytest.mark.asyncio
async def test_probe_handles_empty_input() -> None:
    assert await probe_endpoints([]) == []


def test_configured_provider_endpoints_missing_db(tmp_path) -> None:
    missing = tmp_path / "nope.db"
    assert configured_provider_endpoints(str(missing)) == []


def test_configured_provider_endpoints_reads_enabled_rows(tmp_path) -> None:
    import sqlite3

    db_path = tmp_path / "octop.db"
    conn = sqlite3.connect(db_path)
    conn.execute(
        "CREATE TABLE providers (name TEXT, base_url TEXT, enabled INTEGER)"
    )
    conn.executemany(
        "INSERT INTO providers (name, base_url, enabled) VALUES (?, ?, ?)",
        [
            ("kept", "https://api.example.com/v1", 1),
            ("disabled", "https://off.example.com/v1", 0),
            ("blank", None, 1),
        ],
    )
    conn.commit()
    conn.close()

    endpoints = configured_provider_endpoints(str(db_path))
    assert endpoints == [("kept", "https://api.example.com/v1")]


def test_configured_provider_endpoints_tolerates_bad_schema(tmp_path) -> None:
    import sqlite3

    db_path = tmp_path / "octop.db"
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE unrelated (x INTEGER)")
    conn.commit()
    conn.close()

    assert configured_provider_endpoints(str(db_path)) == []


# Keep a direct reference so linters do not flag the import as unused.
assert socket is not None
assert asyncio is not None
