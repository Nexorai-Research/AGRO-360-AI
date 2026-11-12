// Public surface of M14 Communications (#comms): the message outbox with consent and preference enforcement, opt-out, delivery log and the consumers of M08 events.
// The provider that really sends (SMS / WhatsApp / e-mail gateway) is a port (`MessageSender`); none is wired yet, so messages stay QUEUED and say so.
export {
  enqueueMessage,
  dispatchQueued,
  listMessages,
  deliverySummary,
  isStopKeyword,
  handleInboundReply,
  optOutToken,
  readOptOutToken,
  applyOptOutLink,
  processCrmEvents,
  runGreetingJob,
  recordUnstoredDelivery,
  messagesByIds,
} from '../application/outbox.ts';
export type { Channel, MessageSender, EnqueueInput, MessageView } from '../application/outbox.ts';
export { createMockSender, messageSenderFromEnv } from '../application/mock-sender.ts';
export type { MockSender, MockSentRecord } from '../application/mock-sender.ts';
export { createMessageDraft, getMessageDraft, listMessageDrafts, queueMessageDraft, discardMessageDraft } from '../application/message-drafts.ts';
export type { MessageDraftView, MessageDraftSource } from '../application/message-drafts.ts';
