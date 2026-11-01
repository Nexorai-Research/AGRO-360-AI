-- 0006 Outbox relay support (SAD V3.0 §8.5, ADR 0002).
-- The relay must read unpublished messages across ALL tenants. Instead of widening the API role, a separate narrowly-granted
-- role is used: agro_relay has BYPASSRLS but privileges ONLY on shared.outbox_message (no other table). It is never used by the API.
ALTER TABLE shared.outbox_message
  ADD COLUMN last_error text,
  ADD COLUMN dead_at timestamptz;

-- The relay claims the oldest unpublished, non-dead message per ordering key first (per-aggregate ordering).
CREATE INDEX outbox_ready ON shared.outbox_message (created_at) WHERE published_at IS NULL AND dead_at IS NULL;
CREATE INDEX outbox_ordering ON shared.outbox_message (tenant_id, ordering_key, created_at) WHERE published_at IS NULL AND dead_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agro_relay') THEN
    CREATE ROLE agro_relay NOLOGIN NOSUPERUSER BYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA shared TO agro_relay;
GRANT SELECT, UPDATE ON shared.outbox_message TO agro_relay;   -- nothing else; no INSERT/DELETE, no other tables
