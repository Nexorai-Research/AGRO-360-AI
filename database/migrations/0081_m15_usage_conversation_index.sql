-- 0081 M15 assistant: index the usage rows by conversation.
-- Deleting a conversation detaches its usage rows (0080: UPDATE ... SET conversation_id = NULL WHERE conversation_id = ...) and the history view reads them per conversation; without an index both scan the whole usage table of the franchise.
-- Partial: detached rows (conversation_id null) are never looked up by conversation, so they stay out of the index. Additive only.
CREATE INDEX IF NOT EXISTS assistant_usage_conversation_idx ON ai.assistant_usage (tenant_id, conversation_id) WHERE conversation_id IS NOT NULL;
