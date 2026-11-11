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

export function createMockSender(): MockSender {
  const sent: MockSentRecord[] = [];
  let n = 0;
  return {
    sent,
    async send(m) {
      if (m.recipient.endsWith('0000')) throw new Error('mock gateway: number rejected');
      const providerRef = `mock-${++n}-${m.id.slice(-8)}`;
      sent.push({ ...m, providerRef });
      return { providerRef, delivery: m.recipient.endsWith('9999') ? 'UNDELIVERED' : 'DELIVERED' };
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
