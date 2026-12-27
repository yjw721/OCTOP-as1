"""Regression tests for the container egress allow list (deploy/docker/firewall-init.sh).

The self-hosted image rejects every outbound connection that is not on the
allow list, and the rejection is delivered as an ICMP port-unreachable. From
the application's point of view that looks exactly like a broken network:
``httpx`` raises ``ConnectError: [Errno 111] Connection refused`` in a couple of
milliseconds, the browser reports "Failed to fetch", and the UI shows
"Failed to fetch WeChat QR code: All connection attempts failed".

Two failure modes produced that symptom and are therefore pinned here:

1. A host was missing from the list entirely — ``ilinkai.weixin.qq.com`` (the
   WeChat iLink Bot QR login endpoint) was never allow-listed.
2. A host was listed with the wrong port — ``api.discord.com:413`` and
   ``api.weixin.qq.com:413`` were typos for ``:443``. The rule existed and was
   consistent with the list, so the script's own self-check stayed green while
   the feature was still unreachable.

The tests parse the shell script directly, so they keep working without a
running container and fail loudly on the next regression.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

FIREWALL_SCRIPT = (
    Path(__file__).resolve().parents[3] / "deploy" / "docker" / "firewall-init.sh"
)


def _read_script() -> str:
    if not FIREWALL_SCRIPT.is_file():
        pytest.skip(f"firewall script not found at {FIREWALL_SCRIPT}")
    return FIREWALL_SCRIPT.read_text(encoding="utf-8")


def _allowlist(name: str) -> list[str]:
    """Return the ``host:port`` entries of a built-in allow list."""
    match = re.search(
        rf"^{name}_DEFAULT=\"([^\"]*)\"$", _read_script(), re.MULTILINE
    )
    assert match, f"{name}_DEFAULT is not defined in firewall-init.sh"
    return match.group(1).split()


def _as_mapping(entries: list[str]) -> dict[str, str]:
    mapping: dict[str, str] = {}
    for entry in entries:
        host, _, port = entry.rpartition(":")
        assert host and port, f"malformed allow list entry: {entry!r}"
        mapping[host] = port
    return mapping


# ── Hosts the channel features actually depend on ────────────────────────────

# WeChat QR login (phase 1 + phase 2) and message delivery.
WECHAT_REQUIRED = (
    "ilinkai.weixin.qq.com",
    "novac2c.cdn.weixin.qq.com",
    "liteapp.weixin.qq.com",
    "work.weixin.qq.com",
    "api.weixin.qq.com",
    "qyapi.weixin.qq.com",
    "weixin.qq.com",
)

# Other IM providers whose "test connection" button hits these endpoints.
OTHER_CHANNEL_REQUIRED = (
    "open.feishu.cn",
    "api.dingtalk.com",
    "api.telegram.org",
    "api.discord.com",
    "api.slack.com",
)


@pytest.mark.parametrize("host", WECHAT_REQUIRED)
def test_wechat_hosts_are_allow_listed(host: str) -> None:
    """Every host the WeChat channel talks to must be on the channel list."""
    mapping = _as_mapping(_allowlist("CHANNEL_ALLOW_HOSTS"))
    assert host in mapping, (
        f"{host} is missing from CHANNEL_ALLOW_HOSTS_DEFAULT — the WeChat "
        "channel cannot reach it and the request is rejected by the egress "
        "REJECT rule (surfaces as Errno 111 / 'Failed to fetch')."
    )


@pytest.mark.parametrize("host", OTHER_CHANNEL_REQUIRED)
def test_other_channel_hosts_are_allow_listed(host: str) -> None:
    mapping = _as_mapping(_allowlist("CHANNEL_ALLOW_HOSTS"))
    assert host in mapping, f"{host} is missing from CHANNEL_ALLOW_HOSTS_DEFAULT"


@pytest.mark.parametrize("host", WECHAT_REQUIRED + OTHER_CHANNEL_REQUIRED)
def test_channel_hosts_use_port_443(host: str) -> None:
    """A typo'd port creates a rule that never matches real traffic.

    ``api.discord.com:413`` looks plausible next to the real entries but the
    rule then permits port 413 only, so the TLS handshake on 443 is rejected.
    """
    mapping = _as_mapping(_allowlist("CHANNEL_ALLOW_HOSTS"))
    assert mapping[host] == "443", (
        f"{host} is allow-listed on port {mapping[host]}, expected 443 — "
        "the rule matches nothing and the host stays unreachable."
    )


def test_no_allow_list_entry_uses_a_bogus_port() -> None:
    """Guard the whole built-in lists against typo'd ports.

    413 is the port that a copy/paste slip produced; 80/8080 are the only
    other plausible values, and none of the built-in endpoints use them.
    """
    for name in ("CHANNEL_ALLOW_HOSTS", "MODEL_ALLOW_HOSTS"):
        for host, port in _as_mapping(_allowlist(name)).items():
            assert port == "443", f"{name}: {host} is listed on port {port}"


def test_channel_and_model_lists_do_not_collide_with_browser_list() -> None:
    """The three built-in lists must stay independent.

    ``CHANNEL_ALLOW_HOSTS`` and ``MODEL_ALLOW_HOSTS`` may be replaced wholesale
    through the environment; the browser list must not depend on them.
    """
    script = _read_script()
    assert "BROWSER_ALLOW_HOSTS_DEFAULT=" in script
    assert "BROWSER_ALLOW_HOSTS=\"${BROWSER_ALLOW_HOSTS:-$BROWSER_ALLOW_HOSTS_DEFAULT}\"" in script


def test_critical_host_probe_is_present() -> None:
    """The self-check must include a real TCP handshake.

    The original self-check only compared the allow list against the installed
    iptables rules, which cannot detect a typo'd port or a missing host —
    both look perfectly consistent. A socket probe is what actually catches
    them, so its presence is pinned here.
    """
    script = _read_script()
    assert "create_connection" in script, (
        "firewall-init.sh must probe critical hosts with a real TCP handshake"
    )
    assert "CRITICAL_HOSTS=" in script
    for host in ("ilinkai.weixin.qq.com", "api.discord.com"):
        assert host in script, f"{host} must be part of the critical host probe"


def test_ilinkai_is_part_of_the_critical_probe() -> None:
    """The WeChat QR login host is the one that broke in production."""
    script = _read_script()
    probe = re.search(r"^CRITICAL_HOSTS=\"([^\"]*)\"$", script, re.MULTILINE)
    assert probe, "CRITICAL_HOSTS is not defined in firewall-init.sh"
    hosts = probe.group(1).split()
    for host in ("ilinkai.weixin.qq.com", "work.weixin.qq.com"):
        assert host in hosts, f"{host} missing from the critical host probe"
