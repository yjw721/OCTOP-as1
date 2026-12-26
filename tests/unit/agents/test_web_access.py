"""Host-wide networking (联网) policy — persistence, gating and tool effects."""

from __future__ import annotations

import json

import pytest

from octop.infra.agents.settings.tool_catalog import (
    builtin_tool_available,
    effective_tools_disabled,
)
from octop.infra.agents.settings.web_access import (
    WEB_ACCESS_SETTINGS_KEY,
    WEB_BROWSER_TOOLS,
    WEB_SEARCH_TOOLS,
    WebAccessSettings,
    load_web_access_settings,
    normalize_web_access_settings,
    save_web_access_settings,
)


class _FakeRepo:
    """Minimal ``SettingsRepo`` stand-in (key/value only)."""

    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    def get(self, key: str) -> str | None:
        return self.store.get(key)

    def set(self, key: str, value: str) -> None:
        self.store[key] = value

    def delete(self, key: str) -> None:
        self.store.pop(key, None)


def test_defaults_allow_every_network_tool() -> None:
    settings = WebAccessSettings()
    assert settings.enabled is True
    assert settings.search_enabled is True
    assert settings.browser_enabled is True
    assert settings.disabled_tools() == set()


def test_master_switch_off_blocks_all_web_tools() -> None:
    settings = WebAccessSettings(enabled=False)
    assert settings.disabled_tools() == WEB_SEARCH_TOOLS | WEB_BROWSER_TOOLS
    assert settings.allows_tool("tavily_search") is False
    assert settings.allows_tool("web_fetch") is False
    assert settings.allows_tool("ls") is True


def test_sub_switches_gate_independently() -> None:
    search_only = WebAccessSettings(search_enabled=False)
    assert "tavily_search" in search_only.disabled_tools()
    assert "web_fetch" not in search_only.disabled_tools()

    browser_only = WebAccessSettings(browser_enabled=False)
    assert "web_fetch" in browser_only.disabled_tools()
    assert "browser_use" in browser_only.disabled_tools()
    assert "tavily_search" not in browser_only.disabled_tools()


def test_round_trip_through_settings_repo() -> None:
    repo = _FakeRepo()
    saved = save_web_access_settings(
        repo, enabled=False, search_enabled=True, browser_enabled=False
    )
    assert saved.enabled is False
    assert saved.browser_enabled is False
    assert WEB_ACCESS_SETTINGS_KEY in repo.store

    loaded = load_web_access_settings(repo)
    assert loaded == saved


def test_missing_key_yields_defaults() -> None:
    assert load_web_access_settings(_FakeRepo()) == WebAccessSettings()


def test_corrupt_json_degrades_to_defaults() -> None:
    repo = _FakeRepo()
    repo.set(WEB_ACCESS_SETTINGS_KEY, "{not json")
    assert load_web_access_settings(repo) == WebAccessSettings()


def test_normalize_ignores_unknown_payload() -> None:
    assert normalize_web_access_settings("nope") == WebAccessSettings()
    assert normalize_web_access_settings({"enabled": False}).enabled is False


def test_policy_folds_into_effective_denylist() -> None:
    cfg = {"tools_disabled": ["execute"]}
    policy = WebAccessSettings(enabled=False)
    disabled = effective_tools_disabled(cfg, web_access=policy)
    assert "execute" in disabled
    assert "tavily_search" in disabled
    assert "web_fetch" in disabled


def test_policy_leaves_denylist_untouched_when_enabled() -> None:
    cfg = {"tools_disabled": ["execute"]}
    disabled = effective_tools_disabled(cfg, web_access=WebAccessSettings())
    assert disabled == {"execute"}


def test_builtin_availability_reflects_policy() -> None:
    policy = WebAccessSettings(enabled=False)
    assert (
        builtin_tool_available("tavily_search", agent_cfg={}, web_access=policy)
        is False
    )
    assert (
        builtin_tool_available("web_fetch", agent_cfg={}, web_access=policy) is False
    )
    assert builtin_tool_available("ls", agent_cfg={}, web_access=policy) is True
    # The per-agent switch still applies on top of an enabled global policy.
    assert (
        builtin_tool_available(
            "tavily_search",
            agent_cfg={"web_search_tools": False},
            web_access=WebAccessSettings(),
        )
        is False
    )


@pytest.mark.parametrize("tool", sorted(WEB_SEARCH_TOOLS))
def test_search_tools_are_gated_by_search_switch(tool: str) -> None:
    policy = WebAccessSettings(search_enabled=False)
    assert not policy.allows_tool(tool)


@pytest.mark.parametrize("tool", sorted(WEB_BROWSER_TOOLS))
def test_browser_tools_are_gated_by_browser_switch(tool: str) -> None:
    policy = WebAccessSettings(browser_enabled=False)
    assert not policy.allows_tool(tool)


def test_storage_payload_is_json_serialisable() -> None:
    payload = json.dumps(WebAccessSettings(enabled=False).to_storage_dict())
    assert json.loads(payload)["enabled"] is False
