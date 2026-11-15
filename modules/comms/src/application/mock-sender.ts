import { ProviderError } from '../domain/delivery.ts';
import type { Channel, MessageSender } from './outbox.ts';

// The MOCK provider (owner decision: a real SMS / WhatsApp gateway is swapped in later by implementing MessageSender and selecting it with MESSAGE_PROVIDER).
// It sends nothing anywhere. It answers like a gateway would, deterministically, so every path can be tested:
//  - a recipient ending 0000 is refused by the "gateway" (the send throws; the outbox retries, then marks FAILED);
//  - a recipient ending 9999 is accepted but never delivered (delivery UNDELIVERED);
//  - any other recipient is accepted and delivered (DELIVERED).
// Every call is kept in `sent` so a test or the dev console can read what "went out".

export interface MockSentRecord {
  id: string;
  channel: Channel;
  recipient: string;
  body: string;
  language: string;
  providerRef: string;
}
export type MockSender = MessageSender & { readonly sent: MockSentRecord[] };
/** Recipients ending 8881 are refused for good (PERMANENT), 8882 fail temporarily (TRANSIENT), 8883 leave the outcome unknown (UNKNOWN); 0000 stays a plain failure as before. */

export function createMockSender(): MockSender {
  const sent: MockSentRecord[] = [];
  let n = 0;
  const seen = new Map<string, { providerRef: string; delivery: 'DELIVERED' | 'UNDELIVERED' }>();
  return {
    sent,
    name: 'mock',
    async send(m) {
      const again = seen.get(m.idempotencyKey); // like a real gateway: the same idempotency key is answered with the first result, nothing goes out twice
      if (again) return again;
      if (m.recipient.endsWith('8881')) throw new ProviderError('PERMANENT', 'mock gateway: number is blocked');
      if (m.recipient.endsWith('8882')) throw new ProviderError('TRANSIENT', 'mock gateway: temporarily unavailable');
      if (m.recipient.endsWith('8883')) throw new ProviderError('UNKNOWN', 'mock gateway: connection lost after the request was sent');
      if (m.recipient.endsWith('0000')) throw new Error('mock gateway: number rejected');
      const providerRef = `mock-${++n}-${m.id.slice(-8)}`;
      sent.push({ id: m.id, channel: m.channel, recipient: m.recipient, body: m.body, language: m.language, providerRef });
      const r = { providerRef, delivery: m.recipient.endsWith('9999') ? ('UNDELIVERED' as const) : ('DELIVERED' as const) };
      seen.set(m.idempotencyKey, r);
      return r;
    },
  };
}

/** Chooses the provider from the MESSAGE_PROVIDER setting: `mock` -> the mock adapter; empty -> none (messages stay QUEUED and say so). Anything else is refused at start-up, never silently ignored. */
export function messageSenderFromEnv(provider: string | undefined, nodeEnv?: string): MessageSender | null {
  const p = (provider ?? '').trim().toLowerCase();
  if (p === '') return null;
  if (p === 'mock') {
    if (nodeEnv === 'production') throw new Error('MESSAGE_PROVIDER=mock is not allowed in production: nothing would reach a real person');
    return createMockSender();
  }
  throw new Error(`MESSAGE_PROVIDER "${provider}" is not a known provider (use "mock", or add an adapter)`);
}
