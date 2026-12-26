"""tests/integration/test_web_access_api.py — host-wide 联网 policy HTTP contract.

The networking policy is the single control point for every network
capability, so the API must:
  - report the effective policy (and what it currently blocks),
  - persist a change so a later GET reflects it,
  - reject an unauthenticated caller.
"""

from __future__ import annotations

from octop.infra.agents.settings.web_access import (
    WEB_BROWSER_TOOLS,
    WEB_SEARCH_TOOLS,
    load_web_access_settings,
)


async def test_get_returns_enabled_policy_by_default(env):
    c, _, auth = env
    r = await c.get("/api/web-access", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["enabled"] is True
    assert body["search_enabled"] is True
    assert body["browser_enabled"] is True
    assert body["scope"] == "host"
    assert body["blocked_tools"] == []
    assert set(body["search_tools"]) == set(WEB_SEARCH_TOOLS)
    assert set(body["browser_tools"]) == set(WEB_BROWSER_TOOLS)


async def test_put_persists_and_is_read_back(env):
    c, _, auth = env
    r = await c.put(
        "/api/web-access",
        headers=auth,
        json={"enabled": False, "search_enabled": True, "browser_enabled": True},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["enabled"] is False
    # Master off ⇒ every network tool is gated away.
    assert "tavily_search" in body["blocked_tools"]
    assert "web_fetch" in body["blocked_tools"]

    r = await c.get("/api/web-access", headers=auth)
    assert r.status_code == 200
    assert r.json()["enabled"] is False


async def test_put_search_only_blocks_search_tools(env):
    c, _, auth = env
    r = await c.put(
        "/api/web-access",
        headers=auth,
        json={"enabled": True, "search_enabled": False, "browser_enabled": True},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["enabled"] is True
    assert body["search_enabled"] is False
    assert "tavily_search" in body["blocked_tools"]
    assert "web_fetch" not in body["blocked_tools"]


async def test_put_browser_only_blocks_browser_tools(env):
    c, _, auth = env
    r = await c.put(
        "/api/web-access",
        headers=auth,
        json={"enabled": True, "search_enabled": True, "browser_enabled": False},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["browser_enabled"] is False
    assert "web_fetch" in body["blocked_tools"]
    assert "tavily_search" not in body["blocked_tools"]


async def test_policy_is_stored_in_settings_repo(env):
    c, srv, auth = env
    await c.put(
        "/api/web-access",
        headers=auth,
        json={"enabled": False, "search_enabled": False, "browser_enabled": False},
    )
    stored = load_web_access_settings(srv.services.settings_repo)
    assert stored.enabled is False
    assert stored.search_enabled is False
    assert stored.browser_enabled is False


async def test_requires_authentication(env):
    c, _srv, _auth = env
    r = await c.get("/api/web-access")
    assert r.status_code in (401, 403)

    r = await c.put(
        "/api/web-access",
        json={"enabled": False, "search_enabled": False, "browser_enabled": False},
    )
    assert r.status_code in (401, 403)
