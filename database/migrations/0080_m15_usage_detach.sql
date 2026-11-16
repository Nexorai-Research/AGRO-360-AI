-- 0080 M15 assistant: usage rows outlive a deleted conversation.
-- Deleting a conversation removes its text, but the usage rows (tokens, latency, outcome; never text) feed the franchise limits, the abuse review and the governance numbers: they must not
-- disappear with it, or deleting a conversation would reset them. The rows are detached from the conversation instead (conversation_id set to null).
GRANT UPDATE (conversation_id) ON ai.assistant_usage TO agro_app;
