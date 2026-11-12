// M15 domain events (module overview: RecommendationCreated, ApprovalGranted, DriftDetected). Written to the transactional outbox in the same transaction as the change, so a consumer never sees an
// event for something that was rolled back. Payloads carry ids and numbers only: never an approval token, a payload of a recommendation, a customer name or a prompt.
import { writeOutbox } from '#kernel';
import type { Tx } from '#kernel';

export const AI_EVENTS = ['RecommendationCreated', 'ApprovalGranted', 'RiskSignalRaised', 'DriftDetected'] as const;
export type AiEvent = (typeof AI_EVENTS)[number];

export const emitAi = (
  tx: Tx,
  aggregateType: 'recommendation' | 'risk_signal',
  aggregateId: string,
  eventType: AiEvent,
  payload: Record<string, unknown>,
): Promise<string> => writeOutbox(tx, { aggregateType: `ai.${aggregateType}`, aggregateId, eventType, payload, aggregateVersion: 1 });
