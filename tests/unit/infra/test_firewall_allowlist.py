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


# ── Mail connectors (IMAP/SMTP are NOT on 443) ───────────────────────────────


def test_mail_allow_list_uses_imap_and_smtp_ports() -> None:
    """The egress allow list only opened 443, so every mailbox connector failed.

    Mail connectors use IMAPS 993 and SMTP submission 587 (plus 465/995/143/25
    on some providers). Allowing only port 443 makes probe_credentials raise
    ``[Errno 111] Connection refused`` immediately.
    """
    entries = _allowlist("MAIL_ALLOW_HOSTS")
    assert entries, "MAIL_ALLOW_HOSTS_DEFAULT is empty"
    pairs = set(entries)
    for expected in (
        "imap.163.com:993",
        "smtp.163.com:587",
        "imap.qq.com:993",
        "smtp.qq.com:587",
        "imap.qiye.aliyun.com:993",
        "smtp.qiye.aliyun.com:587",
    ):
        assert expected in pairs, f"{expected} missing from MAIL_ALLOW_HOSTS_DEFAULT"


def test_discovery_scans_connectors_and_mail_ports() -> None:
    """Dynamic discovery must cover configured connectors, not just providers.

    A user's corporate mailbox lives on a custom host derived from the email
    domain (or an explicit imap_host/smtp_host), so the 443-only provider/
    channel scan cannot cover it.
    """
    script = _read_script()
    assert "SELECT kind, config_json FROM connectors" in script
    assert "add_mail_hosts" in script
    assert 'kind in ("mail", "qq-mail")' in script
    assert "MAIL_PORTS = (993, 587, 465, 143, 25, 995)" in script
    assert "MAIL_ALLOW_HOSTS}" in script


def test_critical_mail_endpoints_are_probed() -> None:
    """The TCP self-check must cover IMAP/SMTP ports, not just 443."""
    script = _read_script()
    probe = re.search(
        r"^CRITICAL_MAIL_ENDPOINTS=\"([^\"]*)\"$", script, re.MULTILINE
    )
    assert probe, "CRITICAL_MAIL_ENDPOINTS is not defined"
    for endpoint in (
        "imap.163.com:993",
        "smtp.163.com:465",
        "smtp.163.com:587",
        "imap.qq.com:993",
    ):
        assert endpoint in probe.group(1).split()
