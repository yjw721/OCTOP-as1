"""QQ mail and other IMAP/SMTP mailbox gateway."""

from __future__ import annotations

import contextlib
import email
import imaplib
import json
import smtplib
import ssl
from email import policy
from email.mime.text import MIMEText
from typing import Any

from octop.infra.connectors.mail_servers import (
    IMAP_CONNECT_TIMEOUT,
    NETEASE_IMAP_HOSTS,
    NETEASE_SMTP_HOSTS,
    correct_netease_imap_host,
    correct_netease_smtp_host,
)

TOOLS: list[dict[str, Any]] = [
    {
        "name": "search_emails",
        "description": "Search recent emails in INBOX (IMAP)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": (
                        "IMAP search criteria (ASCII, e.g. ALL / UNSEEN), or a "
                        "keyword including Chinese to match in From/Subject/Date"
                    ),
                },
                "limit": {"type": "integer", "description": "Max messages, default 10"},
            },
        },
    },
    {
        "name": "read_email",
        "description": "Read a single email body by UID",
        "inputSchema": {
            "type": "object",
            "properties": {
                "uid": {"type": "string", "description": "IMAP UID"},
            },
            "required": ["uid"],
        },
    },
    {
        "name": "send_email",
        "description": "Send a plain-text email via SMTP",
        "inputSchema": {
            "type": "object",
            "properties": {
                "to": {"type": "string"},
                "subject": {"type": "string"},
                "body": {"type": "string"},
            },
            "required": ["to", "subject", "body"],
        },
    },
]

_IMAP_ID_ARGS = (
    '("name" "Octop" "version" "1.0.0" "vendor" "Octop" "support-email" "support@octop.local")'
)

# imaplib 默认未注册 ID 命令。
imaplib.Commands["ID"] = ("AUTH", "NONAUTH", "SELECTED")


def list_tools() -> list[dict[str, Any]]:
    return TOOLS


def call_tool(creds: dict[str, Any], name: str, args: dict[str, Any]) -> str:
    if name == "search_emails":
        return _email_search(creds, args)
    if name == "read_email":
        return _email_read(creds, args)
    if name == "send_email":
        return _email_send(creds, args)
    raise ValueError(f"unknown tool: {name}")


def _parse_message(raw: bytes) -> email.message.Message:
    """Parse raw RFC822 bytes with ``email.policy.default``.

    The default compat32 policy returns ``email.header.Header`` objects for
    header fields carrying raw (non MIME-encoded) non-ASCII bytes; those are
    not JSON serializable and crash ``search_emails``/``read_email`` with
    ``TypeError: Object of type Header is not JSON serializable``. The modern
    policy always yields ``str`` subclasses and additionally decodes
    MIME-encoded words (so subjects render as readable text instead of
    ``=?utf-8?q?...?=``).
    """
    return email.message_from_bytes(raw, policy=policy.default)


def _safe_header(msg: email.message.Message, field: str) -> str:
    """Return *field* as a plain ``str``, safe for JSON under any policy."""
    return str(msg.get(field, "") or "")


# imaplib encodes UID SEARCH arguments as ASCII, so a non-ASCII query cannot be
# sent as an IMAP criterion (and NetEase rejects CHARSET UTF-8 on UID SEARCH).
# Treat such queries as free-text keywords matched against fetched headers,
# scanning newest-first with a bounded window.
_NON_ASCII_SEARCH_SCAN = 200


def _fetch_header_row(imap: imaplib.IMAP4_SSL, uid: bytes) -> dict[str, str] | None:
    _typ, msg_data = imap.uid(
        "fetch", uid, "(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])"
    )
    if not msg_data or not msg_data[0]:
        return None
    hdr = _parse_message(msg_data[0][1])
    return {
        "uid": uid.decode(),
        "from": _safe_header(hdr, "From"),
        "subject": _safe_header(hdr, "Subject"),
        "date": _safe_header(hdr, "Date"),
    }


def _matches_keyword(row: dict[str, str], keyword: str) -> bool:
    needle = keyword.casefold()
    return any(needle in value.casefold() for value in row.values())


def _email_search(creds: dict[str, Any], args: dict[str, Any]) -> str:
    query = str(args.get("query") or "ALL").strip() or "ALL"
    limit = int(args.get("limit") or 10)
    keyword = None if query.isascii() else query
    imap = _imap_login(creds)
    try:
        imap.select("INBOX")
        # NetEase rejects CHARSET UTF-8 on UID SEARCH; omit charset for compatibility.
        _typ, data = imap.uid("search", "ALL" if keyword else query)
        uids = (data[0] or b"").split()
        out: list[dict[str, str]] = []
        if keyword:
            target = max(limit, 1)
            scan = max(target * 20, _NON_ASCII_SEARCH_SCAN)
            for uid in list(reversed(uids))[:scan]:
                row = _fetch_header_row(imap, uid)
                if row and _matches_keyword(row, keyword):
                    out.append(row)
                    if len(out) >= target:
                        break
            return json.dumps(out, ensure_ascii=False, indent=2)
        for uid in reversed(uids[-limit:]):
            row = _fetch_header_row(imap, uid)
            if row:
                out.append(row)
        return json.dumps(out, ensure_ascii=False, indent=2)
    finally:
        with contextlib.suppress(Exception):
            imap.logout()


def _email_read(creds: dict[str, Any], args: dict[str, Any]) -> str:
    uid = str(args.get("uid") or "").strip()
    if not uid:
        raise ValueError("uid is required")
    imap = _imap_login(creds)
    try:
        imap.select("INBOX")
        _typ, msg_data = imap.uid("fetch", uid, "(RFC822)")
        if not msg_data or not msg_data[0]:
            raise ValueError(f"email uid {uid} not found")
        msg = _parse_message(msg_data[0][1])
        body = _extract_body(msg)
        return json.dumps(
            {
                "uid": uid,
                "from": _safe_header(msg, "From"),
                "subject": _safe_header(msg, "Subject"),
                "date": _safe_header(msg, "Date"),
                "body": body,
            },
            ensure_ascii=False,
            indent=2,
        )
    finally:
        with contextlib.suppress(Exception):
            imap.logout()


# Ports that require implicit TLS (SMTPS) rather than STARTTLS.
_IMPLICIT_TLS_PORTS = frozenset({465, 994})


def _smtp_candidates(creds: dict[str, Any]) -> list[tuple[str, int, bool]]:
    """Return ``(host, port, implicit_tls)`` submission endpoints to try.

    NetEase SMTP on 587 can close the connection before the greeting while
    implicit TLS on 465 works reliably; other providers commonly accept both
    STARTTLS 587 and SMTPS 465. Connection-level failures fall through to the
    next candidate instead of failing the whole send.
    """
    from_addr = str(creds.get("email") or "")
    host = correct_netease_smtp_host(from_addr, creds.get("smtp_host"))
    raw_port = creds.get("smtp_port")
    explicit_port = int(raw_port) if raw_port else None
    if explicit_port is not None:
        primary = (host, explicit_port, explicit_port in _IMPLICIT_TLS_PORTS)
        fallback_port = 587 if explicit_port in _IMPLICIT_TLS_PORTS else 465
        fallback = (host, fallback_port, fallback_port in _IMPLICIT_TLS_PORTS)
        # Legacy NetEase connectors stored smtp_port=587; that submission
        # endpoint can close before the greeting while SMTPS 465 succeeds.
        if host in NETEASE_SMTP_HOSTS and explicit_port == 587:
            return [fallback, primary]
        return [primary, fallback]
    if host in NETEASE_SMTP_HOSTS:
        return [(host, 465, True), (host, 587, False)]
    return [(host, 587, False), (host, 465, True)]


def _smtp_send_once(
    host: str,
    port: int,
    implicit_tls: bool,
    from_addr: str,
    password: str,
    msg: MIMEText,
) -> None:
    smtp_cls = smtplib.SMTP_SSL if implicit_tls else smtplib.SMTP
    with smtp_cls(host, port, timeout=IMAP_CONNECT_TIMEOUT) as smtp:
        if not implicit_tls:
            smtp.starttls()
        smtp.login(from_addr, password)
        smtp.send_message(msg)


def _email_send(creds: dict[str, Any], args: dict[str, Any]) -> str:
    to_addr = str(args.get("to") or "").strip()
    subject = str(args.get("subject") or "")
    body = str(args.get("body") or "")
    if not to_addr:
        raise ValueError("to is required")
    from_addr = str(creds.get("email") or "")
    password = str(creds.get("password") or "")
    msg = MIMEText(body, "plain", "utf-8")
    msg["Subject"] = subject
    msg["From"] = from_addr
    msg["To"] = to_addr
    errors: list[str] = []
    for host, port, implicit_tls in _smtp_candidates(creds):
        mode = "SSL" if implicit_tls else "STARTTLS"
        try:
            _smtp_send_once(host, port, implicit_tls, from_addr, password, msg)
            return json.dumps({"ok": True, "to": to_addr}, ensure_ascii=False)
        except (
            # SMTPException inherits OSError in Python 3.12 — never mask
            # definitive auth/recipient/data failures with a port retry.
            smtplib.SMTPAuthenticationError,
            smtplib.SMTPRecipientsRefused,
            smtplib.SMTPSenderRefused,
            smtplib.SMTPDataError,
            smtplib.SMTPNotSupportedError,
        ):
            raise
        except (
            smtplib.SMTPServerDisconnected,
            smtplib.SMTPConnectError,
            ssl.SSLError,
            OSError,
        ) as exc:
            errors.append(f"{host}:{port} ({mode}): {exc}")
    raise RuntimeError("SMTP send failed: " + "; ".join(errors))


def _should_send_imap_id(imap: imaplib.IMAP4_SSL, host: str) -> bool:
    if host in NETEASE_IMAP_HOSTS:
        return True
    caps = {str(c).upper() for c in (imap.capabilities or ())}
    return "ID" in caps


def _imap_send_id(imap: imaplib.IMAP4_SSL) -> None:
    typ, _data = imap._simple_command("ID", _IMAP_ID_ARGS)
    if typ != "OK":
        raise imaplib.IMAP4.error(f"IMAP ID failed: {typ}")


def _imap_login(creds: dict[str, Any]) -> imaplib.IMAP4_SSL:
    user = str(creds.get("email") or "")
    host = correct_netease_imap_host(user, creds.get("imap_host"))
    port = int(creds.get("imap_port") or 993)
    password = str(creds.get("password") or "")
    imap: imaplib.IMAP4_SSL = imaplib.IMAP4_SSL(host, port, timeout=IMAP_CONNECT_TIMEOUT)
    if _should_send_imap_id(imap, host):
        _imap_send_id(imap)
    imap.login(user, password)
    return imap


def probe_credentials(creds: dict[str, Any]) -> None:
    """Validate mailbox credentials via IMAP login + INBOX select."""
    imap = _imap_login(creds)
    try:
        typ, _data = imap.select("INBOX")
        if typ != "OK":
            raise imaplib.IMAP4.error(f"SELECT INBOX failed: {_data}")
    finally:
        with contextlib.suppress(Exception):
            imap.logout()


def _decode_payload(part: email.message.Message, payload: bytes) -> str:
    charset = part.get_content_charset() or "utf-8"
    try:
        return payload.decode(charset, errors="replace")
    except LookupError:
        # Declared charset has no installed codec (e.g. "unknown-8bit", or a
        # bogus name from a broken client): fall back to UTF-8 instead of
        # crashing the whole read_email call.
        return payload.decode("utf-8", errors="replace")


def _extract_body(msg: email.message.Message) -> str:
    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() == "text/plain":
                payload = part.get_payload(decode=True)
                if isinstance(payload, bytes):
                    return _decode_payload(part, payload)
        return ""
    payload = msg.get_payload(decode=True)
    if isinstance(payload, bytes):
        return _decode_payload(msg, payload)
    return str(payload or "")
