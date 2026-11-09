// M14 message templates (UC-241, D3403 section 4). Pure: no database. A template belongs to an event, a channel and a language; its variables must belong to the event's schema,
// a missing language falls back to English, a WhatsApp template also needs the provider's approval, and an e-mail needs a subject.
export const CHANNELS = ['SMS', 'WHATSAPP', 'EMAIL', 'IN_APP'] as const;
export type TemplateChannel = (typeof CHANNELS)[number];
export const LANGUAGES = ['en', 'hi', 'mr'] as const;
export type Language = (typeof LANGUAGES)[number];

/** The variables each event offers. A template may use only these (UC-241 validation). */
export const EVENT_SCHEMAS: Readonly<Record<string, readonly string[]>> = {
  INVOICE_SHARE: ['customer_name', 'invoice_no', 'amount', 'invoice_date', 'invoice_link', 'shop_name'],
  PAYMENT_RECEIPT: ['customer_name', 'receipt_no', 'amount', 'balance', 'shop_name'],
  PAYMENT_DUE: ['customer_name', 'invoice_no', 'amount', 'due_date', 'shop_name'],
  STATEMENT_SHARE: ['customer_name', 'statement_link', 'balance', 'shop_name'],
  GREETING: ['customer_name', 'occasion', 'shop_name'],
  CAMPAIGN_OFFER: ['customer_name', 'offer', 'valid_till', 'shop_name'],
  LOW_STOCK: ['product', 'branch', 'quantity', 'reorder_level'],
  NEAR_EXPIRY: ['product', 'batch_no', 'expiry_date', 'quantity', 'branch'],
  LICENCE_EXPIRY: ['licence_no', 'category', 'expiry_date', 'branch'],
  OVERDUE: ['customer_name', 'amount', 'days_overdue'],
  LARGE_DISCOUNT: ['invoice_no', 'cashier', 'discount', 'branch'],
  INVOICE_CANCELLED: ['invoice_no', 'cashier', 'amount', 'reason', 'branch'],
  CASH_VARIANCE: ['branch', 'shift', 'difference', 'cashier'],
  APPROVAL_PENDING: ['kind', 'requested_by', 'amount', 'link'],
};

const VAR = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;
export const variablesIn = (text: string): string[] => [...new Set([...text.matchAll(VAR)].map((m) => m[1]!))];

/** Length limits per channel (characters). SMS follows a registered DLT template, so it is kept short. */
export const BODY_LIMIT: Readonly<Record<TemplateChannel, number>> = { SMS: 480, WHATSAPP: 1024, EMAIL: 4000, IN_APP: 1000 };

export interface TemplateInput {
  eventKey: string;
  channel: string;
  language: string;
  subject?: string | null;
  body: string;
}
/** Field errors for a template (empty when valid). */
export function validateTemplate(t: TemplateInput): { field: string; message: string }[] {
  const errs: { field: string; message: string }[] = [];
  const schema = EVENT_SCHEMAS[t.eventKey];
  if (!schema) errs.push({ field: 'eventKey', message: `must be one of ${Object.keys(EVENT_SCHEMAS).join(', ')}` });
  if (!(CHANNELS as readonly string[]).includes(t.channel)) errs.push({ field: 'channel', message: `must be one of ${CHANNELS.join(', ')}` });
  if (!(LANGUAGES as readonly string[]).includes(t.language)) errs.push({ field: 'language', message: 'must be en, hi or mr' });
  const body = typeof t.body === 'string' ? t.body : '';
  if (body.trim().length === 0) errs.push({ field: 'body', message: 'is required' });
  const limit = BODY_LIMIT[t.channel as TemplateChannel];
  if (limit && body.length > limit) errs.push({ field: 'body', message: `is too long for ${t.channel} (${limit} characters at most)` });
  if (t.channel === 'EMAIL' && (!t.subject || t.subject.trim().length === 0)) errs.push({ field: 'subject', message: 'an e-mail template needs a subject' });
  if (t.channel !== 'EMAIL' && t.subject) errs.push({ field: 'subject', message: 'only an e-mail template has a subject' });
  if (schema) {
    const unknown = variablesIn(`${t.subject ?? ''} ${body}`).filter((v) => !schema.includes(v));
    if (unknown.length) errs.push({ field: 'body', message: `unknown variable(s) for ${t.eventKey}: ${unknown.join(', ')} (allowed: ${schema.join(', ')})` });
  }
  if (/\{\{[^}]*$|^[^{]*\}\}/.test(body)) errs.push({ field: 'body', message: 'has an unclosed {{ }} placeholder' });
  return errs;
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/**
 * Fills the placeholders. A variable with no value is an error (a message must never go out with a hole in it). In HTML mode every value is escaped, so a customer name cannot inject markup.
 */
export function renderTemplate(text: string, vars: Readonly<Record<string, string | number>>, mode: 'text' | 'html' = 'text'): string {
  const missing: string[] = [];
  const out = text.replace(VAR, (_m, name: string) => {
    const v = vars[name];
    if (v === undefined || v === null || String(v).length === 0) {
      missing.push(name);
      return '';
    }
    return mode === 'html' ? escapeHtml(String(v)) : String(v);
  });
  if (missing.length) throw new RangeError(`missing value for: ${[...new Set(missing)].join(', ')}`);
  return out;
}

export interface StoredTemplate {
  id: string;
  eventKey: string;
  channel: string;
  language: string;
  version: number;
  status: string;
  providerStatus: string;
  body: string;
  subject: string | null;
}
/** The template to use: the newest APPROVED version in the wanted language, else in English (UC-241 alternative flow). null when there is none. */
export function pickTemplate(all: readonly StoredTemplate[], eventKey: string, channel: string, language: string): StoredTemplate | null {
  const latest = (lang: string): StoredTemplate | null =>
    all
      .filter((t) => t.eventKey === eventKey && t.channel === channel && t.language === lang && t.status === 'APPROVED')
      .sort((a, b) => b.version - a.version)[0] ?? null;
  return latest(language) ?? (language !== 'en' ? latest('en') : null);
}

/** Why a template may not be sent (null = it may). UC-243: a WhatsApp template that the provider has not approved blocks the message with a clear error. */
export function sendBlock(t: Pick<StoredTemplate, 'status' | 'channel' | 'providerStatus'>): string | null {
  if (t.status !== 'APPROVED') return 'the template is not approved';
  if (t.channel === 'WHATSAPP' && t.providerStatus !== 'APPROVED')
    return `the WhatsApp template is not approved by the provider (${t.providerStatus.toLowerCase()})`;
  return null;
}
