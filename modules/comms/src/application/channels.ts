import { randomBytes } from 'node:crypto';
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { PROVIDER_CHANNELS, secretsInSettings, validateChannel } from '../domain/channels.ts';
import type { ChannelView, ProviderChannel } from '../domain/channels.ts';
import { cipherMissing, invalid, obj } from './common.ts';
import type { SecretCipher } from './common.ts';

// UC-242 / 243 / 244 channel settings per franchise. Credentials are encrypted before they reach the database and never returned (only the last four characters). A channel can be switched on
// only when it is complete, and the screens hide a channel that is not enabled ("works only when configured").

const COLS = `channel, provider, enabled, sender_id, entity_id, from_address, settings, secret_last4, cost_per_message, version`;
const view = (channel: ProviderChannel, r: Record<string, unknown> | undefined): ChannelView =>
  r
    ? {
        channel,
        configured: true,
        enabled: r.enabled as boolean,
        provider: r.provider as string,
        senderId: (r.sender_id as string | null) ?? null,
        entityId: (r.entity_id as string | null) ?? null,
        fromAddress: (r.from_address as string | null) ?? null,
        settings: withoutVerifyToken(r.settings as Record<string, unknown>),
        secretLast4: (r.secret_last4 as string | null) ?? null,
        costPerMessage: Number(r.cost_per_message),
        version: r.version as number,
      }
    : {
        channel,
        configured: false,
        enabled: false,
        provider: null,
        senderId: null,
        entityId: null,
        fromAddress: null,
        settings: {},
        secretLast4: null,
        costPerMessage: 0,
        version: 0,
      };
/** The webhook verify token is a shared handshake word, not a credential, but it is still not echoed back in full. */
function withoutVerifyToken(s: Record<string, unknown>): Record<string, unknown> {
  const { verifyToken, ...rest } = s;
  return typeof verifyToken === 'string' ? { ...rest, verifyTokenSet: true } : rest;
}

export async function listChannels(tx: Tx): Promise<ChannelView[]> {
  const r = await tx.query(`SELECT ${COLS} FROM comms.channel_config`);
  const by = new Map(r.rows.map((x) => [x.channel as ProviderChannel, x]));
  return PROVIDER_CHANNELS.map((c) => view(c, by.get(c)));
}
/** Which channels a screen may offer: only the enabled ones. */
export async function enabledChannels(tx: Tx): Promise<ProviderChannel[]> {
  return (await listChannels(tx)).filter((c) => c.enabled).map((c) => c.channel);
}

export async function saveChannel(tx: Tx, channel: string, body: unknown, cipher: SecretCipher | null): Promise<ChannelView & { webhookSecret?: string }> {
  if (!(PROVIDER_CHANNELS as readonly string[]).includes(channel)) throw invalid([{ field: 'channel', message: 'must be SMS, WHATSAPP or EMAIL' }]);
  const ch = channel as ProviderChannel;
  const b = obj(body);
  const { values, errors } = validateChannel(ch, b);
  if (!values) throw invalid(errors);
  const leaked = secretsInSettings(values.settings);
  if (leaked.length)
    throw invalid([{ field: 'settings', message: `${leaked.join(', ')} look like credentials; send them as "secret" so they are stored encrypted` }]);
  const cur = (await tx.query(`SELECT version, secret_enc, webhook_enc, settings FROM comms.channel_config WHERE channel = $1 FOR UPDATE`, [ch])).rows[0];
  if (b.expectedVersion !== undefined && cur && Number(b.expectedVersion) !== cur.version)
    throw new DomainError('STALE_VERSION', 'the channel settings were changed by someone else; reload and try again');
  if (values.secret && !cipher) throw cipherMissing();
  const hasSecret = values.secret !== null || (cur?.secret_enc ?? null) !== null;
  if (values.enabled && !hasSecret) throw invalid([{ field: 'secret', message: 'the provider credential is needed to switch the channel on' }]);
  // the webhook handshake word is kept when the update does not send a new one
  const settings = { ...values.settings };
  if (ch === 'WHATSAPP' && settings.verifyToken === undefined && cur?.settings?.verifyToken) settings.verifyToken = cur.settings.verifyToken;
  let webhookSecret: string | undefined;
  let webhookEnc: Buffer | null = cur?.webhook_enc ?? null;
  if (!webhookEnc) {
    if (!cipher) throw cipherMissing();
    webhookSecret = randomBytes(24).toString('hex'); // shown once; the provider is configured with it
    webhookEnc = cipher.encrypt(Buffer.from(webhookSecret, 'utf8'));
  }
  const secretEnc = values.secret ? cipher!.encrypt(Buffer.from(values.secret, 'utf8')) : (cur?.secret_enc ?? null);
  const last4 = values.secret ? values.secret.slice(-4) : null;
  await tx.query(
    `INSERT INTO comms.channel_config (tenant_id, channel, provider, enabled, sender_id, entity_id, from_address, settings, secret_enc, secret_last4, webhook_enc, cost_per_message, updated_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)
     ON CONFLICT (tenant_id, channel) DO UPDATE SET provider = $2, enabled = $3, sender_id = $4, entity_id = $5, from_address = $6, settings = $7::jsonb,
       secret_enc = $8, secret_last4 = coalesce($9, comms.channel_config.secret_last4), webhook_enc = $10, cost_per_message = $11, version = comms.channel_config.version + 1,
       updated_by = $12, updated_at = now()`,
    [
      ch,
      values.provider,
      values.enabled,
      values.senderId,
      values.entityId,
      values.fromAddress,
      JSON.stringify(settings),
      secretEnc,
      last4,
      webhookEnc,
      values.costPerMessage,
      tx.ctx.actorId,
    ],
  );
  await writeAudit(tx, {
    action: 'comms.channel.save',
    targetType: 'comms.channel_config',
    detail: { channel: ch, provider: values.provider, enabled: values.enabled, secretChanged: values.secret !== null },
  });
  const out = (await listChannels(tx)).find((c) => c.channel === ch)!;
  return webhookSecret ? { ...out, webhookSecret } : out;
}

/** Internal: what a sender or a webhook check needs, decrypted. Never returned by an endpoint. */
export async function channelSecrets(
  tx: Tx,
  channel: ProviderChannel,
  cipher: SecretCipher | null,
): Promise<{
  provider: string;
  enabled: boolean;
  senderId: string | null;
  entityId: string | null;
  fromAddress: string | null;
  settings: Record<string, unknown>;
  secret: string | null;
  webhookSecret: string | null;
  costPerMessage: number;
} | null> {
  const r = (
    await tx.query(
      `SELECT provider, enabled, sender_id, entity_id, from_address, settings, secret_enc, webhook_enc, cost_per_message FROM comms.channel_config WHERE channel = $1`,
      [channel],
    )
  ).rows[0];
  if (!r) return null;
  const dec = (b: Buffer | null): string | null => (b && cipher ? cipher.decrypt(b).toString('utf8') : null);
  return {
    provider: r.provider,
    enabled: r.enabled,
    senderId: r.sender_id,
    entityId: r.entity_id,
    fromAddress: r.from_address,
    settings: r.settings,
    secret: dec(r.secret_enc),
    webhookSecret: dec(r.webhook_enc),
    costPerMessage: Number(r.cost_per_message),
  };
}
