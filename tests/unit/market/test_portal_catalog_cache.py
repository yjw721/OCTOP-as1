"""Caching behaviour of the portal market catalogs.

The expert catalog is a single large JSON document that can arrive very
slowly from some CDN edges. These tests pin the behaviour that keeps the
market pages responsive: a long-lived cache, single-flighted reads that do
not hold the lock across the network call, stale-on-failure fallback, and a
wall-clock ceiling on the fetch itself.
"""

from __future__ import annotations

import json
import threading
import time
from typing import Any

import pytest

import octop.infra.market.http as market_http
from octop.infra.market import PortalMarketError, clear_market_cache
from octop.infra.market import source as market_source


def _body(items: list[dict[str, Any]]) -> bytes:
    return json.dumps({"success": True, "data": {"items": items}}).encode()


@pytest.fixture(autouse=True)
def _isolated_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OCTOP_PORTAL_ORIGIN", "https://octop.cloud")
    clear_market_cache()
    market_source.stop_prefetch()


def test_cached_catalog_is_reused_within_ttl(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    def fake_fetch(url: str, *, limit: int) -> bytes:
        del limit
        calls.append(url)
        return _body([{"id": "a"}])

    monkeypatch.setattr(market_http, "fetch_bytes", fake_fetch)
    first = market_source.cached("experts")
    second = market_source.cached("experts")
    assert first == second
    assert len(calls) == 1


def test_stale_copy_is_served_when_refresh_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    state = {"fail": False}

    def fake_fetch(url: str, *, limit: int) -> bytes:
        del limit
        if state["fail"]:
            raise PortalMarketError("unreachable: refused", network=True)
        return _body([{"id": "a"}])

    monkeypatch.setattr(market_http, "fetch_bytes", fake_fetch)
    monkeypatch.setattr(market_source, "_CACHE_TTL_SECONDS", 0.0)

    assert market_source.cached("experts") == [{"id": "a"}]
    state["fail"] = True
    # The refresh fails, but the previous copy is still served instead of
    # failing the request.
    assert market_source.cached("experts") == [{"id": "a"}]


def test_stale_copy_is_dropped_when_it_is_too_old(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_fetch(url: str, *, limit: int) -> bytes:
        del limit
        raise PortalMarketError("unreachable: refused", network=True)

    monkeypatch.setattr(market_http, "fetch_bytes", fake_fetch)
    monkeypatch.setattr(market_source, "_STALE_MAX_AGE_SECONDS", 0.0)

    with pytest.raises(PortalMarketError):
        market_source.cached("experts")


def test_concurrent_reads_share_one_upstream_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = 0
    in_flight = 0
    peak = 0
    lock = threading.Lock()
    release = threading.Event()

    def fake_fetch(url: str, *, limit: int) -> bytes:
        nonlocal calls, in_flight, peak
        del limit
        with lock:
            calls += 1
            in_flight += 1
            peak = max(peak, in_flight)
        # Hold the request open so the second caller has to wait for it.
        release.wait(2.0)
        with lock:
            in_flight -= 1
        return _body([{"id": "a"}])

    monkeypatch.setattr(market_http, "fetch_bytes", fake_fetch)
    monkeypatch.setattr(market_source, "_CACHE_TTL_SECONDS", 0.0)

    results: list[list[dict[str, Any]]] = []
    errors: list[BaseException] = []

    def worker() -> None:
        try:
            results.append(market_source.cached("experts"))
        except BaseException as exc:  # pragma: no cover - surfaced below
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for thread in threads:
        thread.start()
    time.sleep(0.2)
    release.set()
    for thread in threads:
        thread.join(10)

    assert not errors
    assert len(results) == 4
    # One upstream read was shared by every caller.
    assert calls == 1
    assert peak == 1


def test_refresh_failure_does_not_block_readers_with_a_usable_copy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A background refresh must not make the UI wait for it."""
    state = {"fail": False}

    def fake_fetch(url: str, *, limit: int) -> bytes:
        del limit
        if state["fail"]:
            release.wait(2.0)
            raise PortalMarketError("unreachable: refused", network=True)
        return _body([{"id": "a"}])

    monkeypatch.setattr(market_http, "fetch_bytes", fake_fetch)
    monkeypatch.setattr(market_source, "_CACHE_TTL_SECONDS", 0.0)

    assert market_source.cached("experts") == [{"id": "a"}]

    state["fail"] = True
    release = threading.Event()
    refresher = threading.Thread(
        target=lambda: market_source.cached("experts", force=True), daemon=True
    )
    refresher.start()
    time.sleep(0.2)

    # The refresh is still running; a reader gets the previous copy at once.
    started = time.monotonic()
    assert market_source.cached("experts") == [{"id": "a"}]
    assert time.monotonic() - started < 1.0

    release.set()
    refresher.join(10)


def test_fetch_honours_the_total_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    """A slow-but-steady transfer must not drag on forever."""

    class _SlowResponse:
        status = 200
        headers: Any = None

        def __enter__(self) -> "_SlowResponse":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def read(self, size: int) -> bytes:
            time.sleep(0.05)
            return b"x" * size

    monkeypatch.setattr(market_http, "urlopen", lambda *a, **k: _SlowResponse())
    monkeypatch.setattr(market_http, "FETCH_DEADLINE_SECONDS", 0.1)

    with pytest.raises(PortalMarketError) as excinfo:
        market_http.fetch_bytes("https://octop.cloud/api/market/experts", limit=1 << 20)
    assert "timeout" in str(excinfo.value)
