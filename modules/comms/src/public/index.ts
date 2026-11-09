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
// UC-241..248 (M14 slice 2): templates, channel settings, in-app notification centre and alert rules, delivery logs, opt-out list, provider callbacks, provider adapters and bulk campaigns.
export {
  listTemplates as listCatalogueTemplates,
  getTemplate as getCatalogueTemplate,
  createTemplate as createCatalogueTemplate,
  updateDraft as updateCatalogueDraft,
  approveTemplate as approveCatalogueTemplate,
  retireTemplate as retireCatalogueTemplate,
  setProviderStatus as setCatalogueProviderStatus,
  previewTemplate as previewCatalogueTemplate,
  composeFromTemplate as composeFromCatalogueTemplate,
} from '../application/template-catalogue.ts';
export type { TemplateView as CatalogueTemplateView } from '../application/template-catalogue.ts';
export { listChannels, enabledChannels, saveChannel, channelSecrets } from '../application/channels.ts';
export {
  listNotifications,
  unreadCount,
  markRead,
  markAllRead,
  notify,
  archiveOld,
  ensureDefaultRules,
  listRules,
  saveRules,
  raiseAlert,
  dailyDigest,
  ARCHIVE_AFTER_DAYS,
} from '../application/notifications.ts';
export type { NotificationView, NotifyInput, RuleView } from '../application/notifications.ts';
export { listLogs, resendFailed, listOptOuts, addOptOut, removeOptOut, applyDeliveryReports, handleInbound } from '../application/logs.ts';
export type { LogRow, OptOutView, DeliveryReport } from '../application/logs.ts';
export {
  createCampaign,
  getCampaign,
  listCampaigns,
  approveCampaign,
  cancelCampaign,
  sendCampaignBatch,
  campaignReport,
  APPROVAL_THRESHOLD,
} from '../application/campaigns.ts';
export type { CampaignView, Member } from '../application/campaigns.ts';
export { channelSender, parseWhatsAppWebhook, parseSmsWebhook } from '../application/providers.ts';
export type { Fetch, ParsedWebhook } from '../application/providers.ts';
export type { SecretCipher } from '../application/common.ts';
export { verifySignature, signBody, webhookChallenge, validateChannel } from '../domain/channels.ts';
export type { ChannelView, ProviderChannel } from '../domain/channels.ts';
export { EVENT_SCHEMAS, renderTemplate as renderCatalogueTemplate, validateTemplate as validateCatalogueTemplate, sendBlock } from '../domain/templates.ts';
export { ALERT_EVENTS, DEFAULT_RULES } from '../domain/alerts.ts';
export { advance, maskRecipient, statusFromProvider, retryDelayMinutes } from '../domain/delivery-status.ts';
