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
    details: 'Customer details',
    mobile: 'Mobile',
    village: 'Village',
    statement: 'Statement',
    asOn: 'As on',
    totalDebit: 'Total debit',
    totalCredit: 'Total credit',
    outstanding: 'Outstanding balance',
    history: 'Transaction history',
    none: 'No transactions in this period.',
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
    details: 'ग्राहक विवरण',
    mobile: 'मोबाइल',
    village: 'गाँव',
    statement: 'विवरण पत्र',
    asOn: 'दिनांक तक',
    totalDebit: 'कुल नामे',
    totalCredit: 'कुल जमा',
    outstanding: 'बकाया शेष',
    history: 'लेन-देन का इतिहास',
    none: 'इस अवधि में कोई लेन-देन नहीं।',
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
    details: 'ग्राहक तपशील',
    mobile: 'मोबाइल',
    village: 'गाव',
    statement: 'विवरणपत्र',
    asOn: 'या तारखेपर्यंत',
    totalDebit: 'एकूण नावे',
    totalCredit: 'एकूण जमा',
    outstanding: 'बाकी रक्कम',
    history: 'व्यवहार इतिहास',
    none: 'या कालावधीत कोणताही व्यवहार नाही.',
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
/** The page's own styles. They are inside the document so a shared link and a printout need nothing else; the app shows the same document through a constructable style sheet. */
const STATEMENT_CSS = `
body{margin:0;padding:24px;font:14px/1.6 system-ui,'Segoe UI','Noto Sans Devanagari','Nirmala UI',sans-serif;color:#10261a;background:#f3f7f4}
.sheet{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.head{display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:12px;background:#1b7a45;color:#fff;border-radius:12px;padding:18px 22px}
.head h1{font-size:22px;margin:0;line-height:1.3}.head h2{font-size:15px;margin:2px 0 0;font-weight:500}.head p{margin:0;font-size:13px}
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.box{background:#fff;border:1px solid #d9e1db;border-radius:12px;padding:14px 18px}
.box h3{margin:0 0 8px;font-size:13px;color:#1b7a45}
.box dl{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;margin:0}.box dt{color:#4b5f54}.box dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.card{background:#fff;border:1px solid #d9e1db;border-left:4px solid #1b7a45;border-radius:10px;padding:12px 14px;color:#4b5f54;font-size:13px}
.card b{display:block;margin-top:4px;font-size:19px;color:#10261a;font-variant-numeric:tabular-nums}.card.due{border-left-color:#b4232a}.card.due b{color:#b4232a}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;min-width:640px}th,td{padding:9px 10px;border-bottom:1px solid #e3eae5;text-align:left;vertical-align:top}
th{background:#eef3ef;font-size:12px;color:#33483c}tbody tr:nth-child(even) td{background:#fafcfa}.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tr.total td{font-weight:700;background:#eef3ef}
.muted{color:#4b5f54;font-size:12px;margin:0}
@media (max-width:560px){.head{padding:14px}body{padding:10px}.box{padding:12px}}
@page{size:A4;margin:12mm}
@media print{.sheet{max-width:none;gap:10px}body{padding:0;background:#fff;font-size:12px}.head{background:#fff;color:#10261a;border:1px solid #10261a}.scroll{overflow:visible}table{min-width:0}tr,.card,.box{break-inside:avoid}thead{display:table-header-group}}
`;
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
        `<tr><td>${esc(l.date)}</td><td>${esc(l.document ?? '-')}</td><td>${esc(l.label)}</td><td class="n">${dec(l.debit) ? money(l.debit) : ''}</td><td class="n">${dec(l.credit) ? money(l.credit) : ''}</td><td class="n">${money(l.balance)}</td></tr>`,
    )
    .join('');
  const closing = dec(s.closing);
  const total = (k: 'debit' | 'credit'): string =>
    money(
      toFixed(
        s.lines.reduce((t, l) => add(t, dec(l[k])), 0n),
        4,
      ),
    );
  const rupees = (v: string): string => `₹${v}`;
  const period = s.from || s.to ? `${s.from ?? ''} - ${s.to ?? s.asOn}` : L.all!;
  const row = (term: string, value: string | null): string => (value ? `<dt>${esc(term)}</dt><dd>${esc(value)}</dd>` : '');
  const card = (title: string, value: string, cls = ''): string => `<div class="card${cls}">${esc(title)}<b>${esc(value)}</b></div>`;
  return `<!doctype html><html lang="${s.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(L.title)} - ${esc(s.customer.name)}</title>
<style>${STATEMENT_CSS}</style></head><body><div class="sheet">
<div class="head"><div><h1>${esc(co?.tradeName ?? co?.legalName ?? '')}</h1><h2>${esc(L.title)}</h2></div><p>${esc(L.asOn)}: ${esc(s.asOn)}</p></div>
<div class="two"><section class="box"><h3>${esc(L.details)}</h3><dl>${row(L.customer!, s.customer.name)}${row(L.village!, s.customer.village)}${row(L.mobile!, s.customer.mobile)}</dl></section>
<section class="box"><h3>${esc(L.statement)}</h3><dl>${row(L.period!, period)}${row(closing >= 0n ? L.owes! : L.owedToYou!, rupees(money(toFixed(closing < 0n ? -closing : closing, 4))))}${row(L.dueNow!, rupees(money(s.overdue)))}${dec(s.onAccount) > 0n ? row(L.onAccount!, rupees(money(s.onAccount))) : ''}</dl></section></div>
<div class="cards">${card(L.opening!, rupees(money(s.opening)))}${card(L.totalDebit!, rupees(total('debit')))}${card(L.totalCredit!, rupees(total('credit')))}${card(L.outstanding!, rupees(money(toFixed(closing > 0n ? closing : 0n, 4))), closing > 0n ? ' due' : '')}${card(L.closing!, rupees(money(s.closing)))}</div>
<section class="box"><h3>${esc(L.history)}</h3><div class="scroll"><table><thead><tr><th>${esc(L.date)}</th><th>${esc(L.document)}</th><th>${esc(L.particulars)}</th><th class="n">${esc(L.debit)}</th><th class="n">${esc(L.credit)}</th><th class="n">${esc(L.balance)}</th></tr></thead><tbody>
<tr class="total"><td colspan="5">${esc(L.opening)}</td><td class="n">${money(s.opening)}</td></tr>${rows || `<tr><td colspan="6">${esc(L.none)}</td></tr>`}
<tr class="total"><td colspan="3">${esc(L.closing)}</td><td class="n">${total('debit')}</td><td class="n">${total('credit')}</td><td class="n">${money(s.closing)}</td></tr></tbody></table></div></section>
<p class="muted">${esc(L.note)}</p></div></body></html>`;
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
