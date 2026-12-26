"""Load a plugin or expert catalog from the Octop portal.

The portal catalog is a single large JSON document (the expert market is
~770 KB). On some EdgeOne edges that document arrives at ~20 KB/s, so a
foreground read can block for tens of seconds. Three things keep the UI
responsive:

* the cached copy is reused for :data:`_CACHE_TTL_SECONDS` instead of the
  previous 30 seconds, so the slow read happens rarely;
* :func:`start_prefetch` warms both catalogs in a background thread, so the
  first UI hit usually finds a warm cache;
* reads are single-flighted and never hold the lock across the network call,
  so concurrent UI requests no longer queue behind each other.

When a refresh fails the previous copy is served stale rather than failing the
request outright.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any

import octop.infra.market.http as market_http
from octop.infra.market.errors import PortalMarketError
from octop.infra.market.normalize import sort_recent

logger = logging.getLogger(__name__)

#: How long a cached catalog stays fresh.
_CACHE_TTL_SECONDS = 900.0
#: How long an expired catalog may still be served when a refresh fails.
_STALE_MAX_AGE_SECONDS = 3600.0
#: How long a cold caller waits for an in-flight load before giving up.
_LOAD_WAIT_SECONDS = 90.0
#: Background refresh period.
_REFRESH_INTERVAL_SECONDS = 600.0

_cache_cv = threading.Condition(threading.Lock())
_plugin_cache: tuple[float, list[dict[str, Any]]] | None = None
_expert_cache: tuple[float, list[dict[str, Any]]] | None = None
_loading: set[str] = set()

_prefetch_thread: threading.Thread | None = None
_prefetch_stop = threading.Event()


def clear_market_cache() -> None:
    """Drop the in-process catalog cache. Tests call this between cases."""
    global _plugin_cache, _expert_cache
    with _cache_cv:
        _plugin_cache = None
        _expert_cache = None
        # A scope left in ``_loading`` by an interrupted read would make the
        # next caller wait for a refresh that is no longer running.
        _loading.clear()


def _slot(scope: str) -> tuple[float, list[dict[str, Any]]] | None:
    return _plugin_cache if scope == "plugins" else _expert_cache


def _store(scope: str, items: list[dict[str, Any]]) -> None:
    global _plugin_cache, _expert_cache
    stamped = (time.monotonic(), items)
    if scope == "plugins":
        _plugin_cache = stamped
    else:
        _expert_cache = stamped


def cached(scope: str, *, force: bool = False) -> list[dict[str, Any]]:
    """Return one scope, reusing the last successful portal read.

    Concurrent callers for the same scope share a single upstream read: the
    second caller waits for the first one instead of issuing its own request.
    When a usable copy already exists it is returned immediately, even while a
    background refresh is running.
    """
    now = time.monotonic()
    with _cache_cv:
        slot = _slot(scope)
        if slot is not None and not force and now - slot[0] < _CACHE_TTL_SECONDS:
            return slot[1]
        if scope in _loading:
            # A refresh is already running. Serve the previous copy when it is
            # still usable; only a cold caller has to wait for the first read.
            if slot is not None and now - slot[0] < _STALE_MAX_AGE_SECONDS:
                return slot[1]
            _cache_cv.wait(timeout=_LOAD_WAIT_SECONDS)
            slot = _slot(scope)
            if slot is not None and time.monotonic() - slot[0] < _STALE_MAX_AGE_SECONDS:
                return slot[1]
            raise PortalMarketError("portal catalog is loading", network=True)
        _loading.add(scope)

    try:
        items = _load_portal(scope)
    except PortalMarketError:
        with _cache_cv:
            slot = _slot(scope)
            _loading.discard(scope)
            _cache_cv.notify_all()
            if slot is not None and time.monotonic() - slot[0] < _STALE_MAX_AGE_SECONDS:
                logger.warning(
                    "portal %s catalog refresh failed; serving stale copy", scope
                )
                return slot[1]
        raise

    with _cache_cv:
        _store(scope, items)
        _loading.discard(scope)
        _cache_cv.notify_all()
    return items


def _load_portal(scope: str) -> list[dict[str, Any]]:
    base = market_http.portal_base()
    if not base:
        raise PortalMarketError("portal url is empty")
    url = f"{base}/api/market/{scope}"
    try:
        payload = market_http.fetch_json(url, limit=market_http.MAX_INDEX_BYTES)
    except PortalMarketError as exc:
        logger.info("portal %s catalog unavailable: %s", scope, exc)
        raise
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise PortalMarketError("portal catalog is invalid")
    data = payload.get("data")
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise PortalMarketError("portal catalog is invalid")
    return sort_recent([item for item in items if isinstance(item, dict)])


def start_prefetch() -> None:
    """Warm both portal catalogs in the background.

    Safe to call more than once; only the first call starts a thread. Set
    ``OCTOP_MARKET_PREFETCH=0`` to keep the process from reaching the network
    at startup (used by the test suite).
    """
    global _prefetch_thread
    if os.environ.get("OCTOP_MARKET_PREFETCH", "1").strip().lower() in {
        "0",
        "false",
        "off",
        "no",
    }:
        return
    with _cache_cv:
        if _prefetch_thread is not None and _prefetch_thread.is_alive():
            return
        _prefetch_stop.clear()
        _prefetch_thread = threading.Thread(
            target=_prefetch_loop, name="octop-market-prefetch", daemon=True
        )
        _prefetch_thread.start()


def stop_prefetch() -> None:
    """Ask the prefetch thread to exit. Used by tests and shutdown paths."""
    _prefetch_stop.set()


def _prefetch_loop() -> None:
    while not _prefetch_stop.is_set():
        for scope in ("experts", "plugins"):
            if _prefetch_stop.is_set():
                return
            try:
                cached(scope, force=True)
            except PortalMarketError as exc:
                logger.info("portal %s prefetch failed: %s", scope, exc)
            except Exception as exc:  # pragma: no cover - defensive
                logger.warning("portal %s prefetch raised: %s", scope, exc)
        _prefetch_stop.wait(_REFRESH_INTERVAL_SECONDS)
