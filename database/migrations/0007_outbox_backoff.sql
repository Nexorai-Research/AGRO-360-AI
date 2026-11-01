-- 0007 Outbox retry backoff. A failed publish is retried with exponential delay instead of immediately, so a short queue/Redis outage
-- cannot burn through max_attempts and park healthy messages as dead.
ALTER TABLE shared.outbox_message ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
DROP INDEX shared.outbox_ready;
CREATE INDEX outbox_ready ON shared.outbox_message (next_attempt_at, created_at) WHERE published_at IS NULL AND dead_at IS NULL;
