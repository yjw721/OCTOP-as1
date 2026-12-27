-- Schema v34: rename the generic IMAP/SMTP connector kind from "qq-mail" to "mail".
-- Only connectors.kind changes; mcp_server_name is intentionally preserved so
-- existing tool names, composer selections and conversation history stay valid.
-- Legacy "qq-mail" remains supported as an alias in catalog/registry.

UPDATE connectors
SET kind = 'mail'
WHERE kind = 'qq-mail';

UPDATE _schema_version SET version = 34;
