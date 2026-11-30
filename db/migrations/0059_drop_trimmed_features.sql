-- This fork removed VIPs, category tabs, multi-pane layouts, the Kanban
-- board, confidential mode and open tracking. Drop their tables.
DROP TABLE IF EXISTS thread_kanban;
DROP TABLE IF EXISTS kanban_columns;
DROP TABLE IF EXISTS inbox_layouts;
DROP TABLE IF EXISTS vip_senders;
DROP TABLE IF EXISTS category_overrides;
DROP TABLE IF EXISTS confidential_messages;
DROP TABLE IF EXISTS message_read_events;
