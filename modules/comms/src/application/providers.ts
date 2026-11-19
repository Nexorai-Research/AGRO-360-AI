import type { Tx } from '#kernel';
import { channelSecrets } from './channels.ts';
import type { SecretCipher } from './common.ts';
import { ProviderError } from './outbox.ts';
import type { MessageSender } from './outbox.ts';

// UC-242 / 243 / 244 provider adapters. `MessageSender` is the port the outbox sends through. Three adapters are built:
//  - WhatsApp Cloud API (graph.facebook.com): a template message to a phone number id.
//  - SMS through an HTTP gateway: a JSON POST with the sender id, DLT entity id and the DLT template id of the event (providers differ in field names; the endpoint and the field names are
//    configurable in the channel settings, so one adapter serves any gateway that takes JSON over HTTPS).
//  - E-mail through an HTTP mail API (apiEndpoint). Plain SMTP is NOT built: it needs a library the project has not chosen (M14-OD-02).
// Nothing is sent unless the channel is enabled and complete. The fetch function is a parameter so the adapters are tested without a network.

export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const TIMEOUT_MS = 10_000;
/** The endpoint comes from the franchise's own settings and the credential is sent to it, so a loopback, private or link-local address (for example a cloud metadata service) is refused. */
export function isInternalHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return true;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return host.includes(':') && (host === '::1' || host === '::' || /^(fc|fd|fe[89ab])/.test(host) || host.startsWith('::ffff:'));
}
async function post(fetchFn: Fetch, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  if (!/^https:\/\//i.test(url)) throw new ProviderError('PERMANENT', 'invalid endpoint: the provider endpoint must be https');
  if (isInternalHost(url)) throw new ProviderError('PERMANENT', 'invalid endpoint: the provider endpoint must be a public host');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      // a refusal (4xx) cannot be cured by sending again; throttling and server trouble can
      const kind = res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408 ? 'PERMANENT' : 'TRANSIENT';
      throw new ProviderError(kind, `provider answered ${res.status}: ${text.slice(0, 160)}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new ProviderError('UNKNOWN', 'provider timeout: the outcome is unknown', undefined);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
const pick = (o: unknown, path: string): string | null => {
  let cur: unknown = o;
  for (const k of path.split('.')) cur = typeof cur === 'object' && cur !== null ? (cur as Record<string, unknown>)[k] : undefined;
  return typeof cur === 'string' || typeof cur === 'number' ? String(cur) : null;
};
const e164 = (mobile: string): string => (mobile.startsWith('+') ? mobile.slice(1) : mobile.length === 10 ? `91${mobile}` : mobile);

/** The sender the outbox uses. It reads the franchise's channel settings for every message, so a channel switched off stops sending at once. */
export function channelSender(tx: Tx, cipher: SecretCipher | null, fetchFn: Fetch): MessageSender {
  return {
    async send(m) {
      if (m.channel === 'CALL') throw new ProviderError('PERMANENT', 'invalid channel: a call is a task for a person, not a message');
      const cfg = await channelSecrets(tx, m.channel, cipher);
      if (!cfg || !cfg.enabled) throw new ProviderError('PERMANENT', `blocked: ${m.channel} is not enabled for this franchise`);
      if (!cfg.secret) throw new ProviderError('PERMANENT', `blocked: no credential stored for ${m.channel}`);
      const s = cfg.settings;
      if (m.channel === 'WHATSAPP') {
        const base = typeof s.apiBase === 'string' ? s.apiBase : 'https://graph.facebook.com/v20.0';
        const r = await post(
          fetchFn,
          `${base}/${String(s.phoneNumberId)}/messages`,
          { Authorization: `Bearer ${cfg.secret}` },
          {
            messaging_product: 'whatsapp',
            to: e164(m.recipient),
            type: 'text',
            text: { body: m.body, preview_url: false },
          },
        );
        return { providerRef: pick(r, 'messages.0.id') };
      }
      if (m.channel === 'SMS') {
        const endpoint = typeof s.endpoint === 'string' ? s.endpoint : '';
        const templateIds = (s.templateIds ?? {}) as Record<string, string>;
        const r = await post(
          fetchFn,
          endpoint,
          { Authorization: `Bearer ${cfg.secret}` },
          {
            sender: cfg.senderId,
            entity_id: cfg.entityId,
            template_id: templateIds.default ?? Object.values(templateIds)[0] ?? null,
            to: m.recipient,
            message: m.body,
            language: m.language,
          },
        );
        return { providerRef: pick(r, typeof s.refField === 'string' ? s.refField : 'id') };
      }
      const endpoint = typeof s.apiEndpoint === 'string' ? s.apiEndpoint : '';
      if (!endpoint) throw new ProviderError('PERMANENT', 'blocked: e-mail is set up for SMTP, which is not built; configure apiEndpoint');
      const r = await post(
        fetchFn,
        endpoint,
        { Authorization: `Bearer ${cfg.secret}` },
        { from: cfg.fromAddress, to: m.recipient, subject: 'Message', html: m.body, text: m.body },
      );
      return { providerRef: pick(r, typeof s.refField === 'string' ? s.refField : 'id') };
    },
  };
}

// ---- webhook payloads -------------------------------------------------------------------------------------------------------------------------------------------------------
export interface ParsedWebhook {
  reports: { providerRef: string; status: string; reason?: string; at?: string }[];
  inbound: { from: string; text: string }[];
}
/** WhatsApp Cloud API: entry[].changes[].value.statuses[] (delivery) and .messages[] (inbound). Anything else is ignored. */
export function parseWhatsAppWebhook(payload: unknown): ParsedWebhook {
  const out: ParsedWebhook = { reports: [], inbound: [] };
  const entries = (payload as { entry?: unknown })?.entry;
  if (!Array.isArray(entries)) return out;
  for (const e of entries)
    for (const ch of Array.isArray(e?.changes) ? e.changes : []) {
      const v = ch?.value ?? {};
      for (const st of Array.isArray(v.statuses) ? v.statuses : []) {
        if (typeof st?.id !== 'string' || typeof st?.status !== 'string') continue;
        const err = Array.isArray(st.errors) ? st.errors[0] : undefined;
        out.reports.push({
          providerRef: st.id,
          status: st.status,
          ...(err ? { reason: String(err.title ?? err.message ?? err.code ?? 'failed').slice(0, 200) } : {}),
          ...(st.timestamp && /^\d+$/.test(String(st.timestamp)) ? { at: new Date(Number(st.timestamp) * 1000).toISOString() } : {}),
        });
      }
      for (const msg of Array.isArray(v.messages) ? v.messages : [])
        if (typeof msg?.from === 'string' && typeof msg?.text?.body === 'string')
          out.inbound.push({ from: msg.from.replace(/^91(?=\d{10}$)/, ''), text: msg.text.body });
    }
  return out;
}
/** A generic SMS delivery report: `{ "reports": [ { "id": "...", "status": "DELIVRD", "reason": "..." } ] }` (the shape the adapter documents to the gateway). */
export function parseSmsWebhook(payload: unknown): ParsedWebhook {
  const out: ParsedWebhook = { reports: [], inbound: [] };
  const list = (payload as { reports?: unknown })?.reports;
  if (Array.isArray(list))
    for (const r of list)
      if (typeof r?.id === 'string' && typeof r?.status === 'string')
        out.reports.push({ providerRef: r.id, status: r.status, ...(typeof r.reason === 'string' ? { reason: r.reason.slice(0, 200) } : {}) });
  const inbound = (payload as { inbound?: unknown })?.inbound;
  if (Array.isArray(inbound))
    for (const i of inbound)
      if (typeof i?.from === 'string' && typeof i?.text === 'string') out.inbound.push({ from: i.from.replace(/^\+?91(?=\d{10}$)/, ''), text: i.text });
  return out;
}
