// M14 channel configuration and webhook checks (UC-242 SMS, UC-243 WhatsApp, UC-244 e-mail). Pure. Credentials are never returned: a view carries only the last four characters.
import { createHmac, timingSafeEqual } from 'node:crypto';

export type ProviderChannel = 'SMS' | 'WHATSAPP' | 'EMAIL';
export const PROVIDER_CHANNELS: readonly ProviderChannel[] = ['SMS', 'WHATSAPP', 'EMAIL'];

export interface ChannelInput {
  provider?: unknown;
  enabled?: unknown;
  senderId?: unknown;
  entityId?: unknown;
  fromAddress?: unknown;
  settings?: unknown;
  secret?: unknown;
  costPerMessage?: unknown;
}
export interface ChannelValues {
  provider: string;
  enabled: boolean;
  senderId: string | null;
  entityId: string | null;
  fromAddress: string | null;
  settings: Record<string, unknown>;
  secret: string | null;
  costPerMessage: number;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validates a channel's settings. A channel can be switched on only when it is complete, so the screen can hide the option otherwise (UC-242 acceptance: "works only when configured").
 * SMS (India, DLT): a 6-letter sender id (header), the principal entity id (digits) and registered template ids. WhatsApp: the phone number id and a webhook verify token.
 * E-mail: SMTP host and port (or a provider api) and a from address.
 */
export function validateChannel(channel: ProviderChannel, i: ChannelInput): { values: ChannelValues | null; errors: { field: string; message: string }[] } {
  const errors: { field: string; message: string }[] = [];
  const provider = str(i.provider);
  if (!provider || provider.length < 2 || provider.length > 40) errors.push({ field: 'provider', message: 'is required (2 to 40 characters)' });
  const enabled = i.enabled === true;
  if (i.enabled !== undefined && typeof i.enabled !== 'boolean') errors.push({ field: 'enabled', message: 'must be true or false' });
  const settings = typeof i.settings === 'object' && i.settings !== null && !Array.isArray(i.settings) ? (i.settings as Record<string, unknown>) : {};
  if (i.settings !== undefined && settings !== i.settings) errors.push({ field: 'settings', message: 'must be an object' });
  const cost = i.costPerMessage === undefined ? 0 : Number(i.costPerMessage);
  if (!Number.isFinite(cost) || cost < 0 || cost > 100) errors.push({ field: 'costPerMessage', message: 'must be a number from 0 to 100' });
  const senderId = str(i.senderId);
  const entityId = str(i.entityId);
  const fromAddress = str(i.fromAddress);
  const secret = str(i.secret);
  if (secret && secret.length < 8) errors.push({ field: 'secret', message: 'looks too short to be a credential' });

  if (enabled) {
    if (channel === 'SMS') {
      if (!senderId || !/^[A-Za-z]{6}$/.test(senderId)) errors.push({ field: 'senderId', message: 'the DLT sender id (header) is 6 letters' });
      if (!entityId || !/^\d{10,25}$/.test(entityId)) errors.push({ field: 'entityId', message: 'the DLT principal entity id is 10 to 25 digits' });
      const ids = settings.templateIds;
      if (typeof ids !== 'object' || ids === null || Object.keys(ids).length === 0)
        errors.push({ field: 'settings.templateIds', message: 'map each event to its DLT-registered template id' });
    }
    if (channel === 'WHATSAPP') {
      if (!str(settings.phoneNumberId)) errors.push({ field: 'settings.phoneNumberId', message: 'is required' });
      if (!str(settings.verifyToken) || String(settings.verifyToken).length < 12)
        errors.push({ field: 'settings.verifyToken', message: 'the webhook verify token needs at least 12 characters' });
    }
    if (channel === 'EMAIL') {
      if (!fromAddress || !EMAIL.test(fromAddress)) errors.push({ field: 'fromAddress', message: 'a valid from address is required' });
      if (!str(settings.smtpHost) && !str(settings.apiEndpoint)) errors.push({ field: 'settings', message: 'give smtpHost (and smtpPort) or apiEndpoint' });
    }
  }
  if (fromAddress && !EMAIL.test(fromAddress)) errors.push({ field: 'fromAddress', message: 'is not a valid e-mail address' });
  if (errors.length) return { values: null, errors };
  return { values: { provider: provider!, enabled, senderId, entityId, fromAddress, settings, secret, costPerMessage: cost }, errors };
}

/** The setting names that hold a secret and must never be stored in the readable `settings`. */
const SECRET_KEYS = /secret|password|token(?!s?Id)|apikey|api_key|authorization/i;
export function secretsInSettings(settings: Record<string, unknown>): string[] {
  return Object.keys(settings).filter((k) => SECRET_KEYS.test(k) && k !== 'verifyToken');
}

/** Verifies `X-Hub-Signature-256: sha256=<hex>` (WhatsApp Cloud API) or a plain hex HMAC-SHA256 over the raw body, in constant time. */
export function verifySignature(secret: string, rawBody: string | Buffer, header: string | undefined): boolean {
  if (!secret || !header) return false;
  const given = header.startsWith('sha256=') ? header.slice(7) : header;
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(given, 'hex'));
}
export const signBody = (secret: string, rawBody: string | Buffer): string => `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;

/** WhatsApp subscription handshake: answer with the challenge only when the mode and verify token match. */
export function webhookChallenge(q: { mode?: string; token?: string; challenge?: string }, verifyToken: string): string | null {
  if (q.mode !== 'subscribe' || !q.token || !q.challenge || !verifyToken) return null;
  const a = Buffer.from(q.token);
  const b = Buffer.from(verifyToken);
  return a.length === b.length && timingSafeEqual(a, b) ? q.challenge : null;
}

export interface ChannelView {
  channel: ProviderChannel;
  configured: boolean;
  enabled: boolean;
  provider: string | null;
  senderId: string | null;
  entityId: string | null;
  fromAddress: string | null;
  settings: Record<string, unknown>;
  secretLast4: string | null;
  costPerMessage: number;
  version: number;
}
