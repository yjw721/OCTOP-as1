"""Regression tests for the generic mail connector rename (qq-mail → mail).

The IMAP/SMTP connector works with any provider (QQ, NetEase, Gmail, custom),
so the catalog name and kind must not imply QQ Mail. Legacy ``qq-mail`` rows
remain readable via aliases and a data migration that preserves
``mcp_server_name`` (hence tool names and conversation references).
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from octop.infra.connectors.catalog import canonical_kind, get_catalog_entry
from octop.infra.connectors.default_open import build_instance_config_json
from octop.infra.connectors.gateway.registry import get_gateway_adapter, mcp_tools_for_kind

_MIGRATION = (
    Path(__file__).resolve().parents[3]
    / "src"
    / "octop"
    / "infra"
    / "db"
    / "migrations"
    / "034_mail_connector_kind.sql"
)


def test_catalog_mail_entry_is_generic() -> None:
    entry = get_catalog_entry("mail")
    assert entry is not None
    assert entry.name.zh == "邮箱"
    assert entry.name.en == "Mail"
    assert entry.icon == "mail"
    assert entry.auth_kind == "imap_app_password"


def test_legacy_qq_mail_kind_resolves_to_mail() -> None:
    assert canonical_kind("qq-mail") == "mail"
    assert get_catalog_entry("qq-mail") == get_catalog_entry("mail")


def test_gateway_adapter_supports_both_canonical_and_legacy_kind() -> None:
    assert get_gateway_adapter("mail") is not None
    assert get_gateway_adapter("mail") == get_gateway_adapter("qq-mail")
    assert {t["name"] for t in mcp_tools_for_kind("mail")} == {
        "search_emails",
        "read_email",
        "send_email",
    }


def test_default_open_config_uses_generic_kind() -> None:
    import json

    raw = build_instance_config_json(kind="mail", email="user@163.com", default_open=True)
    assert raw is not None
    assert json.loads(raw)["email"] == "user@163.com"


def test_migration_034_renames_kind_but_preserves_mcp_server_name() -> None:
    assert _MIGRATION.is_file(), "034_mail_connector_kind.sql is missing"
    conn = sqlite3.connect(":memory:")
    conn.executescript(
        """
        CREATE TABLE _schema_version (version INTEGER NOT NULL);
        INSERT INTO _schema_version VALUES (33);
        CREATE TABLE connectors (
            instance_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            mcp_server_name TEXT NOT NULL
        );
        INSERT INTO connectors VALUES
            ('inst1', 'qq-mail', 'qq-mail__inst1'),
            ('inst2', 'caldav', 'caldav__inst2');
        """
    )
    conn.executescript(_MIGRATION.read_text(encoding="utf-8"))
    rows = conn.execute(
        "SELECT instance_id, kind, mcp_server_name FROM connectors ORDER BY instance_id"
    ).fetchall()
    assert rows == [
        ("inst1", "mail", "qq-mail__inst1"),
        ("inst2", "caldav", "caldav__inst2"),
    ]
    assert conn.execute("SELECT version FROM _schema_version").fetchone()[0] == 34
