"""Host-wide web-access (联网) policy API — the single control point.

Every networking capability (web search, page fetch, browser automation) is
governed from here so the chat surface never has to expose scattered
networking toggles. The policy is persisted in SQLite and hot-applied to
running agents.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from octop.api.deps import get_server, require_permission
from octop.infra.agents.settings.web_access import (
    WEB_BROWSER_TOOLS,
    WEB_SEARCH_TOOLS,
    load_web_access_settings,
    save_web_access_settings,
)
from octop.infra.utils.outbound_diagnostics import (
    configured_provider_endpoints,
    probe_endpoints,
)

router = APIRouter(prefix="/web-access", tags=["settings"])


class WebAccessResponse(BaseModel):
    """Effective networking policy plus the scope it applies to."""

    enabled: bool = Field(description="Master switch for every network capability.")
    search_enabled: bool = Field(description="Web-search tools are available.")
    browser_enabled: bool = Field(
        description="Page fetch / browser automation / desktop capture are available."
    )
    scope: str = Field(
        default="host",
        description="Where the policy applies: 'host' (every expert and team).",
    )
    blocked_tools: list[str] = Field(
        default_factory=list,
        description="Tool names the policy currently keeps away from the model.",
    )
    search_tools: list[str] = Field(default_factory=list)
    browser_tools: list[str] = Field(default_factory=list)


class WebAccessBody(BaseModel):
    enabled: bool = Field(default=True, description="Master switch.")
    search_enabled: bool = Field(default=True, description="Allow web-search tools.")
    browser_enabled: bool = Field(
        default=True, description="Allow page fetch and browser automation."
    )


def _response(settings: Any) -> WebAccessResponse:
    return WebAccessResponse(
        enabled=settings.enabled,
        search_enabled=settings.search_enabled,
        browser_enabled=settings.browser_enabled,
        scope="host",
        blocked_tools=sorted(settings.disabled_tools()),
        search_tools=sorted(WEB_SEARCH_TOOLS),
        browser_tools=sorted(WEB_BROWSER_TOOLS),
    )


@router.get(
    "",
    response_model=WebAccessResponse,
    summary="Get the host-wide web-access policy",
    description=(
        "Return the persisted networking policy. The policy applies to every "
        "expert and team on this host; per-agent tool settings can still "
        "disable individual tools on top of it."
    ),
)
async def get_web_access(
    _: Any = Depends(require_permission("search")),
    server: Any = Depends(get_server),
) -> WebAccessResponse:
    return _response(load_web_access_settings(server.services.settings_repo))


@router.put(
    "",
    response_model=WebAccessResponse,
    summary="Update the host-wide web-access policy",
    description=(
        "Persist the networking policy and hot-apply it: running agents drop "
        "the gated network tools on their next turn."
    ),
)
async def put_web_access(
    body: WebAccessBody,
    _: Any = Depends(require_permission("search")),
    server: Any = Depends(get_server),
) -> WebAccessResponse:
    settings = save_web_access_settings(
        server.services.settings_repo,
        enabled=body.enabled,
        search_enabled=body.search_enabled,
        browser_enabled=body.browser_enabled,
    )
    runtime = getattr(server, "app_runtime", None)
    registry = getattr(runtime, "agent_registry", None) if runtime else None
    if registry is not None:
        registry.sync_all_effective_tools_disabled()
    return _response(settings)


# ─── Outbound diagnostics ───────────────────────────────────────────────────
#
# The policy above governs *whether tools may run*. It says nothing about
# whether the host can actually reach the internet. On a self-hosted install
# behind an egress whitelist, a misconfigured provider looks identical to a
# dead network from the UI, so expose a probe that names the cause.


class OutboundProbeResponse(BaseModel):
    """Per-endpoint connectivity verdicts for the configured providers."""

    ok: bool = Field(description="True when every endpoint is reachable.")
    checked: int = Field(description="How many endpoints were probed.")
    reachable: int = Field(description="How many endpoints accepted a connection.")
    blocked: int = Field(
        description="How many were refused by the egress whitelist."
    )
    results: list[dict[str, Any]] = Field(default_factory=list)


@router.get(
    "/diagnostics",
    response_model=OutboundProbeResponse,
    summary="Probe outbound connectivity for the configured providers",
    description=(
        "Open a TCP connection to every enabled provider's base URL and "
        "classify the outcome. Endpoints refused within a second are "
        "reported as 'blocked_by_firewall' — the self-hosted image's egress "
        "allow list rejects them — rather than as a generic network error."
    ),
)
async def get_web_access_diagnostics(
    _: Any = Depends(require_permission("search")),
    server: Any = Depends(get_server),
) -> OutboundProbeResponse:
    paths = getattr(server.services, "paths", None)
    db_path = str(getattr(paths, "db", "") or "")
    if not db_path:
        db_path = "/data/.octop/octop.db"
    endpoints = configured_provider_endpoints(db_path)
    results = await probe_endpoints(endpoints)
    reachable = sum(1 for item in results if item.status == "reachable")
    blocked = sum(1 for item in results if item.status == "blocked_by_firewall")
    return OutboundProbeResponse(
        ok=bool(results) and reachable == len(results),
        checked=len(results),
        reachable=reachable,
        blocked=blocked,
        results=[item.to_dict() for item in results],
    )
