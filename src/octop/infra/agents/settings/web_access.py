"""Host-global web-access (联网) policy persisted in SQLite ``settings``.

The chat surface must not expose scattered networking toggles, so every
network capability is governed from one persisted host-level switch:

* ``enabled`` — master switch. When off, no agent may reach the network.
* ``search_enabled`` — web-search tools (``tavily_search`` …).
* ``browser_enabled`` — page fetch / browser automation / desktop capture.

The policy is applied by folding the gated tool names into the effective
builtin denylist, so the running harness drops them on the next turn
(``AgentManager.sync_effective_tools_disabled``).
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any

from octop.infra.db.repos.settings import SettingsRepo

logger = logging.getLogger(__name__)

WEB_ACCESS_SETTINGS_KEY = "web_access"

#: Web-search tool names gated by ``search_enabled``.
WEB_SEARCH_TOOLS: frozenset[str] = frozenset(
    {
        "tavily_search",
        "brave_search",
        "deepseek_search",
        "google_search",
        "kimi_search",
        "yuanbao_search",
        "searchfree_search",
    }
)

#: Page-fetch / browser-automation / desktop-capture tools gated by
#: ``browser_enabled``.
WEB_BROWSER_TOOLS: frozenset[str] = frozenset(
    {
        "web_fetch",
        "browser_use",
        "desktop_screenshot",
    }
)

#: Every tool that reaches the network.
WEB_TOOLS: frozenset[str] = WEB_SEARCH_TOOLS | WEB_BROWSER_TOOLS


@dataclass(frozen=True)
class WebAccessSettings:
    """Persisted host-wide networking policy."""

    enabled: bool = True
    search_enabled: bool = True
    browser_enabled: bool = True

    def to_storage_dict(self) -> dict[str, bool]:
        return {
            "enabled": self.enabled,
            "search_enabled": self.search_enabled,
            "browser_enabled": self.browser_enabled,
        }

    def allows_tool(self, name: str) -> bool:
        """Whether ``name`` may run under the current policy."""
        if name in WEB_SEARCH_TOOLS:
            return self.enabled and self.search_enabled
        if name in WEB_BROWSER_TOOLS:
            return self.enabled and self.browser_enabled
        return True

    def disabled_tools(self) -> set[str]:
        """Tool names the policy keeps away from the model."""
        return {name for name in WEB_TOOLS if not self.allows_tool(name)}


def normalize_web_access_settings(raw: Any) -> WebAccessSettings:
    """Coerce a stored payload into settings; missing keys keep the default."""
    if not isinstance(raw, dict):
        return WebAccessSettings()
    defaults = WebAccessSettings()

    def _flag(key: str, fallback: bool) -> bool:
        value = raw.get(key)
        return fallback if value is None else bool(value)

    return WebAccessSettings(
        enabled=_flag("enabled", defaults.enabled),
        search_enabled=_flag("search_enabled", defaults.search_enabled),
        browser_enabled=_flag("browser_enabled", defaults.browser_enabled),
    )


def load_web_access_settings(settings_repo: SettingsRepo | None) -> WebAccessSettings:
    """Load ``web_access`` from ``SettingsRepo``; corrupt JSON degrades to default."""
    if settings_repo is None:
        return WebAccessSettings()
    raw = settings_repo.get(WEB_ACCESS_SETTINGS_KEY)
    if not raw:
        return WebAccessSettings()
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        logger.warning(
            "Corrupt %s JSON in settings table; using defaults", WEB_ACCESS_SETTINGS_KEY
        )
        return WebAccessSettings()
    return normalize_web_access_settings(parsed)


def save_web_access_settings(
    settings_repo: SettingsRepo,
    *,
    enabled: bool,
    search_enabled: bool,
    browser_enabled: bool,
) -> WebAccessSettings:
    """Validate and persist the host-wide networking policy."""
    settings = WebAccessSettings(
        enabled=bool(enabled),
        search_enabled=bool(search_enabled),
        browser_enabled=bool(browser_enabled),
    )
    settings_repo.set(
        WEB_ACCESS_SETTINGS_KEY,
        json.dumps(settings.to_storage_dict(), ensure_ascii=False),
    )
    return settings


__all__ = [
    "WEB_ACCESS_SETTINGS_KEY",
    "WEB_BROWSER_TOOLS",
    "WEB_SEARCH_TOOLS",
    "WEB_TOOLS",
    "WebAccessSettings",
    "load_web_access_settings",
    "normalize_web_access_settings",
    "save_web_access_settings",
]
