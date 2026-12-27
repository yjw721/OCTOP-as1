"""Connector probes must explain an immediate egress refusal in user terms.

In the secure self-hosted image, an outbound connection that is not on the
container allow list is rejected with ``REJECT --reject-with icmp-port-unreachable``.
Python surfaces that as ``ConnectionRefusedError: [Errno 111] Connection refused``
within milliseconds — the same errno as an offline remote host, but with a
completely different fix.

``_classify_probe_error`` attaches ``error_code=CONNECTOR_EGRESS_BLOCKED`` so
the frontend can show a localized, actionable message instead of the raw errno.
"""

from __future__ import annotations

import errno

from octop.infra.connectors.probe import _classify_probe_error


def test_connection_refused_is_classified_as_egress_blocked() -> None:
    result = _classify_probe_error(
        ConnectionRefusedError(errno.ECONNREFUSED, "Connection refused"),
        "qq-mail",
    )
    assert result["ok"] is False
    assert result["error_code"] == "CONNECTOR_EGRESS_BLOCKED"
    assert "111" in result["error"]


def test_aggregated_refusal_is_classified_as_egress_blocked() -> None:
    """imaplib / socket retries can fold refusals into one OSError."""
    result = _classify_probe_error(
        OSError("Multiple exceptions: [Errno 111] Connection refused"),
        "qq-mail",
    )
    assert result["error_code"] == "CONNECTOR_EGRESS_BLOCKED"


def test_timeout_is_not_misclassified_as_egress_blocked() -> None:
    """A timeout means the packet left the container — not a local REJECT."""
    result = _classify_probe_error(TimeoutError("timed out"), "qq-mail")
    assert result["ok"] is False
    assert "error_code" not in result
    assert result["error"] == "timed out"


def test_auth_error_is_not_misclassified_as_egress_blocked() -> None:
    result = _classify_probe_error(ValueError("invalid credentials"), "qq-mail")
    assert "error_code" not in result
