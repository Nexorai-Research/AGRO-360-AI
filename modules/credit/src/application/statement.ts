import { createHash, randomBytes } from 'node:crypto';
import { DomainError, UUID_RE, add, dec, toFixed, uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { getCompanyProfile } from '#org';
import { getCustomer } from '#customer';
import { assertId, audit, notFound, today } from './common.ts';
import { customerLedger, receivablesAging } from './credit.ts';
import { LANGUAGES } from '../domain/collections.ts';

// M09 UC-166: the customer statement. It is built from the ledger of the books (so it can never disagree with them), every line carries the number of the document it comes from, and it
// reads in the customer's language (English, Hindi, Marathi). It is printable HTML (a PDF library is not chosen yet, M07-OD-09); the share link carries a secret token, only its hash is
// stored, and it opens one customer's statement until it expires.

type Lang = (typeof LANGUAGES)[number];
const LABELS: Record<Lang, Record<string, string>> = {
  en: {
    title: 'Statement of account',
    customer: 'Customer',
    period: 'Period',
    all: 'All dates',
    date: 'Date',
    particulars: 'Particulars',
    document: 'Document',
    debit: 'Debit (you owe)',
    credit: 'Credit (you paid)',
    balance: 'Balance',
    opening: 'Opening balance',
    closing: 'Closing balance',
    dueNow: 'Overdue now',
    onAccount: 'Advance with us',
    owes: 'You owe',
    owedToYou: 'We owe you',
    note: 'Debit is what you owe us; credit is what you paid or were credited. Balance is what you owe after each line.',
    SALE: 'Purchase on credit',
    SALE_RETURN: 'Goods returned (credit note)',
    SALE_CANCEL: 'Bill cancelled',
    RECEIPT: 'Payment received',
    RECEIPT_BOUNCE: 'Cheque returned by the bank',
    INTEREST: 'Interest on overdue amount',
    BOUNCE_CHARGE: 'Cheque return charge',
    WRITE_OFF: 'Amount written off',
    SETTLEMENT_DISCOUNT: 'Settlement discount',
    OPENING_DUE: 'Opening balance brought forward',
    MERGE_RECLASS: 'Balance moved from a duplicate record',
    MERGE_UNDO: 'Balance moved back',
    OTHER: 'Entry',
  },
  hi: {
    title: 'खाता विवरण',
    customer: 'ग्राहक',
    period: 'अवधि',
    all: 'सभी तिथियाँ',
    date: 'तारीख',
    particulars: 'विवरण',
    document: 'दस्तावेज़',
    debit: 'नामे (आपको देना)',
    credit: 'जमा (आपने दिया)',
    balance: 'शेष',
    opening: 'प्रारंभिक शेष',
    closing: 'अंतिम शेष',
    dueNow: 'अभी देय (विलंबित)',
    onAccount: 'हमारे पास अग्रिम',
    owes: 'आपको देना है',
    owedToYou: 'हमें आपको देना है',
    note: 'नामे वह है जो आपको हमें देना है; जमा वह है जो आपने दिया या आपके खाते में जमा हुआ। शेष हर पंक्ति के बाद आपकी बाकी रकम है।',
    SALE: 'उधार खरीद',
    SALE_RETURN: 'माल वापसी (क्रेडिट नोट)',
    SALE_CANCEL: 'बिल रद्द',
    RECEIPT: 'भुगतान प्राप्त',
    RECEIPT_BOUNCE: 'चेक बैंक से वापस आया',
    INTEREST: 'विलंबित रकम पर ब्याज',
    BOUNCE_CHARGE: 'चेक वापसी शुल्क',
    WRITE_OFF: 'बट्टे खाते में डाली गई रकम',
    SETTLEMENT_DISCOUNT: 'समझौता छूट',
    OPENING_DUE: 'पिछला शेष',
    MERGE_RECLASS: 'दोहरे रिकॉर्ड से स्थानांतरित शेष',
    MERGE_UNDO: 'शेष वापस स्थानांतरित',
    OTHER: 'प्रविष्टि',
  },
  mr: {
    title: 'खाते विवरण',
    customer: 'ग्राहक',
    period: 'कालावधी',
    all: 'सर्व तारखा',
    date: 'तारीख',
    particulars: 'तपशील',
    document: 'कागदपत्र',
    debit: 'नावे (तुम्हाला द्यायचे)',
    credit: 'जमा (तुम्ही दिले)',
    balance: 'शिल्लक',
    opening: 'सुरुवातीची शिल्लक',
    closing: 'अखेरची शिल्लक',
    dueNow: 'आता थकीत',
    onAccount: 'आमच्याकडे आगाऊ रक्कम',
    owes: 'तुम्हाला द्यायचे आहे',
    owedToYou: 'आम्हाला तुम्हाला द्यायचे आहे',
    note: 'नावे म्हणजे तुम्ही आम्हाला द्यायची रक्कम; जमा म्हणजे तुम्ही दिलेली किंवा तुमच्या खात्यात जमा झालेली रक्कम. शिल्लक म्हणजे प्रत्येक ओळीनंतर तुमची बाकी.',
    SALE: 'उधारीवर खरेदी',
    SALE_RETURN: 'माल परत (क्रेडिट नोट)',
    SALE_CANCEL: 'बिल रद्द',
    RECEIPT: 'पैसे मिळाले',
    RECEIPT_BOUNCE: 'चेक बँकेतून परत आला',
    INTEREST: 'थकीत रकमेवर व्याज',
    BOUNCE_CHARGE: 'चेक परत शुल्क',
    WRITE_OFF: 'निर्लेखित रक्कम',
    SETTLEMENT_DISCOUNT: 'तडजोड सवलत',
    OPENING_DUE: 'पुढे आणलेली शिल्लक',
    MERGE_RECLASS: 'दुहेरी नोंदीतून हलवलेली शिल्लक',
    MERGE_UNDO: 'शिल्लक परत हलवली',
    OTHER: 'नोंद',
  },
};
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const money = (v: string): string => Number(toFixed(dec(v), 2)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export interface StatementLine {
  date: string;
  purpose: string;
  label: string;
  document: string | null;
  debit: string;
  credit: string;
  balance: string;
}
export interface Statement {
  customer: { id: string; name: string; mobile: string | null; village: string | null };
  language: Lang;
  from: string | null;
  to: string | null;
  opening: string;
  closing: string;
  lines: StatementLine[];
  overdue: string;
  onAccount: string;
  asOn: string;
}
/** Numbers of the documents behind the journals, so each line can say "Receipt RCT-000012" or "Invoice INV-...". */
async function documentNumbers(tx: Tx, rows: { sourceType: string; sourceId: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = (t: string): string[] => [...new Set(rows.filter((r) => r.sourceType === t).map((r) => r.sourceId))];
  const put = (rs: { id: string; n: string | null }[]): void => rs.forEach((x) => x.n && out.set(x.id, x.n));
  const q = async (sql: string, t: string): Promise<void> => {
    const list = ids(t);
    if (list.length) put((await tx.query<{ id: string; n: string | null }>(sql, [list])).rows);
  };
  await q(`SELECT id::text, number AS n FROM credit.receipt WHERE id = ANY($1::uuid[])`, 'credit.receipt');
  await q(`SELECT doc_id::text AS id, doc_number AS n FROM credit.receivable WHERE doc_type = 'INVOICE' AND doc_id = ANY($1::uuid[])`, 'sales.invoice');
  await q(`SELECT id::text, debit_note_no AS n FROM credit.interest_line WHERE id = ANY($1::uuid[])`, 'credit.interest');
  await q(`SELECT id::text, number AS n FROM credit.write_off WHERE id = ANY($1::uuid[])`, 'credit.write_off');
  await q(`SELECT id::text, number AS n FROM credit.settlement WHERE id = ANY($1::uuid[])`, 'credit.settlement');
  await q(`SELECT id::text, 'CHQ ' || cheque_no AS n FROM credit.cheque WHERE id = ANY($1::uuid[])`, 'credit.cheque');
  return out;
}
export async function customerStatement(
  tx: Tx,
  customerId: string,
  f: { from?: string | null; to?: string | null; language?: Lang | null } = {},
): Promise<Statement> {
  assertId(customerId, 'customer');
  const c = await getCustomer(tx, customerId);
  const led = await customerLedger(tx, customerId, { ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) });
  const nums = await documentNumbers(tx, led.entries);
  const asOn = await today(tx);
  const ag = (await receivablesAging(tx, asOn, { customerId })).rows[0];
  const lang = (f.language ?? c.language ?? 'en') as Lang;
  const overdue = ag ? Object.entries(ag.buckets).reduce((a, [k, v]) => (k === 'NOT_DUE' ? a : add(a, dec(v))), 0n) : 0n;
  return {
    customer: { id: c.id, name: c.name, mobile: c.mobile ?? null, village: c.village },
    language: LANGUAGES.includes(lang) ? lang : 'en',
    from: f.from ?? null,
    to: f.to ?? null,
    opening: led.opening,
    closing: led.closing,
    lines: led.entries.map((e) => ({
      date: e.date,
      purpose: e.purpose,
      label: LABELS[LANGUAGES.includes(lang) ? lang : 'en'][e.purpose] ?? LABELS.en[e.purpose] ?? LABELS.en.OTHER!,
      document: nums.get(e.sourceId) ?? null,
      debit: e.debit,
      credit: e.credit,
      balance: e.balance,
    })),
    overdue: toFixed(overdue, 4),
    onAccount: ag?.onAccount ?? '0.0000',
    asOn,
  };
}
export async function renderStatementHtml(
  tx: Tx,
  customerId: string,
  f: { from?: string | null; to?: string | null; language?: Lang | null } = {},
): Promise<string> {
  const s = await customerStatement(tx, customerId, f);
  const L = LABELS[s.language];
  const co = await getCompanyProfile(tx).catch(() => null);
  const rows = s.lines
    .map(
      (l) =>
        `<tr><td>${esc(l.date)}</td><td>${esc(l.label)}</td><td>${esc(l.document ?? '')}</td><td class="n">${dec(l.debit) ? money(l.debit) : ''}</td><td class="n">${dec(l.credit) ? money(l.credit) : ''}</td><td class="n">${money(l.balance)}</td></tr>`,
    )
    .join('');
  const closing = dec(s.closing);
  return `<!doctype html><html lang="${s.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(L.title)} - ${esc(s.customer.name)}</title>
<style>body{font:14px/1.45 system-ui,'Noto Sans Devanagari',sans-serif;margin:24px;color:#14201a}h1{font-size:20px;margin:0}h2{font-size:15px;margin:2px 0 14px;font-weight:500}table{border-collapse:collapse;width:100%;margin-top:14px}
th,td{border-bottom:1px solid #d9e1db;padding:6px 8px;text-align:left}th{background:#eef3ef;font-size:12px}.n{text-align:right;font-variant-numeric:tabular-nums}.sum{margin-top:16px;display:flex;gap:24px;flex-wrap:wrap}
.sum div{border:1px solid #d9e1db;border-radius:8px;padding:8px 14px}.sum b{display:block;font-size:17px}.muted{color:#5b6b61;font-size:12px;margin-top:14px}</style></head><body>
<h1>${esc(co?.tradeName ?? co?.legalName ?? '')}</h1><h2>${esc(L.title)}</h2>
<p><b>${esc(L.customer)}:</b> ${esc(s.customer.name)}${s.customer.village ? ', ' + esc(s.customer.village) : ''}<br><b>${esc(L.period)}:</b> ${s.from || s.to ? esc(`${s.from ?? ''} - ${s.to ?? s.asOn}`) : esc(L.all)}</p>
<table><thead><tr><th>${esc(L.date)}</th><th>${esc(L.particulars)}</th><th>${esc(L.document)}</th><th class="n">${esc(L.debit)}</th><th class="n">${esc(L.credit)}</th><th class="n">${esc(L.balance)}</th></tr></thead><tbody>
<tr><td colspan="5"><b>${esc(L.opening)}</b></td><td class="n"><b>${money(s.opening)}</b></td></tr>${rows}
<tr><td colspan="5"><b>${esc(L.closing)}</b></td><td class="n"><b>${money(s.closing)}</b></td></tr></tbody></table>
<div class="sum"><div>${esc(closing >= 0n ? L.owes : L.owedToYou)}<b>Rs. ${money(toFixed(closing < 0n ? -closing : closing, 4))}</b></div><div>${esc(L.dueNow)}<b>Rs. ${money(s.overdue)}</b></div>${dec(s.onAccount) > 0n ? `<div>${esc(L.onAccount)}<b>Rs. ${money(s.onAccount)}</b></div>` : ''}</div>
<p class="muted">${esc(L.note)} (${esc(s.asOn)})</p></body></html>`;
}

// ---- secure link ---------------------------------------------------------------------------------------------------------------------------------------------
export async function createStatementLink(
  tx: Tx,
  customerId: string,
  p: { from?: string | null; to?: string | null; language?: Lang | null; ttlDays?: number },
): Promise<{ token: string; expiresAt: string; language: Lang }> {
  assertId(customerId, 'customer');
  const c = await getCustomer(tx, customerId);
  const language = (p.language ?? c.language ?? 'en') as Lang;
  const secret = randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + (p.ttlDays ?? 30) * 86_400_000);
  await tx.query(
    `INSERT INTO credit.statement_link (tenant_id, id, token_hash, customer_id, date_from, date_to, language, expires_at, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::date,$5::date,$6,$7,$8)`,
    [uuidv7(), createHash('sha256').update(secret).digest('hex'), customerId, p.from ?? null, p.to ?? null, language, expires, tx.ctx.actorId],
  );
  await audit(tx, 'credit.statement.share', 'customer.customer', customerId, { ttlDays: p.ttlDays ?? 30 });
  return { token: `${tx.ctx.tenantId}.${secret}`, expiresAt: expires.toISOString(), language };
}
/** Public, unauthenticated read of the one statement a valid unexpired token names. Anything wrong answers the same NOT_FOUND. */
export async function sharedStatementHtml(pool: Parameters<typeof withTenant>[0], token: string): Promise<string> {
  const [tenantId, secret] = token.split('.');
  if (!tenantId || !secret || !UUID_RE.test(tenantId) || secret.length < 20) throw notFound('statement');
  return withTenant(pool, { tenantId, actorId: null, correlationId: 'public-statement' }, async (tx) => {
    const t = (
      await tx.query(
        `SELECT customer_id::text, to_char(date_from,'YYYY-MM-DD') AS f, to_char(date_to,'YYYY-MM-DD') AS t, language FROM credit.statement_link WHERE token_hash = $1 AND expires_at > now()`,
        [createHash('sha256').update(secret).digest('hex')],
      )
    ).rows[0];
    if (!t) throw new DomainError('NOT_FOUND', 'statement not found');
    return renderStatementHtml(tx, t.customer_id, { from: t.f, to: t.t, language: t.language });
  });
}
