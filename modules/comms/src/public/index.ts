// Public surface of M14 Communications (#comms): the message outbox with consent and preference enforcement, opt-out, delivery log and the consumers of M08 events.
// The provider that really sends (SMS / WhatsApp / e-mail gateway) is a port (`MessageSender`); none is wired yet, so messages stay QUEUED and say so.
export {
  enqueueMessage,
  dispatchQueued,
  dispatchReliable,
  recoverStaleClaims,
  resolveUnknown,
  cancelMessage,
  listAttempts,
  ProviderError,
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
export type { Channel, MessageSender, EnqueueInput, MessageView, InTx, DeliveryAttemptView } from '../application/outbox.ts';
export { createTemplate, publishTemplateVersion, retireTemplate, listTemplates } from '../application/templates.ts';
export type { TemplateInput, TemplateView } from '../application/templates.ts';
export type { TemplateVariable } from '../domain/template.ts';
export { createMockSender, messageSenderFromEnv } from '../application/mock-sender.ts';
export type { MockSender, MockSentRecord } from '../application/mock-sender.ts';
export { createMessageDraft, getMessageDraft, listMessageDrafts, queueMessageDraft, discardMessageDraft } from '../application/message-drafts.ts';
export type { MessageDraftView, MessageDraftSource } from '../application/message-drafts.ts';
