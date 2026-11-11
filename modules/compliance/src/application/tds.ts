import { DomainError, Reader, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { fyLabelOf, tdsFor } from '../domain/returns.ts';
import type { InBill, InData, OutData } from '../domain/returns.ts';
import { assertId, audit, fieldError, notFound } from './common.ts';
import { getSettings } from './settings.ts';

// UC-206 TDS and TCS. A section is DATA: code, kind, who it applies to, the normal rate, the higher rate when the PAN is missing and the yearly threshold, from a date. Sections are append-only (a change is a
// new row from a new date). Each purchase bill (TDS) or sales invoice (TCS) is counted once, in the order it is recorded, against the party's total for the financial year; the deduction appears on the
// document that crosses the threshold. Amounts are the figures for filing and for the party's certificate; they are NOT yet posted to the ledger (the treatment of the deduction on the supplier's
// payable is open, M06-OD-09), so the report is reconciled to the register, not the books.

export interface TdsSectionView {
  id: string;
  code: string;
  kind: 'TDS' | 'TCS';
  partyType: 'SUPPLIER' | 'CUSTOMER';
  name: string;
  ratePct: string;
  ratePctNoPan: string;
  annualThreshold: string;
  effectiveFrom: string;
  current: boolean;
}
export async function listTdsSections(tx: Tx): Promise<TdsSectionView[]> {
  const r = await tx.query(
    `SELECT id::text, code, kind, party_type, name, rate_pct::text, rate_no_pan_pct::text, annual_threshold::text, to_char(effective_from,'YYYY-MM-DD') AS d,
            (effective_from = max(effective_from) FILTER (WHERE effective_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date) OVER (PARTITION BY code)) AS cur
       FROM compliance.tds_section ORDER BY code, effective_from DESC`,
  );
  return r.rows.map((x) => ({
    id: x.id,
    code: x.code,
    kind: x.kind,
    partyType: x.party_type,
    name: x.name,
    ratePct: x.rate_pct,
    ratePctNoPan: x.rate_no_pan_pct,
    annualThreshold: x.annual_threshold,
    effectiveFrom: x.d,
    current: x.cur === true,
  }));
}
export async function createTdsSection(tx: Tx, body: unknown, userId?: string): Promise<TdsSectionView> {
  const r = new Reader(body, ['code', 'kind', 'partyType', 'name', 'ratePct', 'ratePctNoPan', 'annualThreshold', 'effectiveFrom']);
  const code = r.str('code', { min: 1, max: 20, required: true, upper: true, pattern: /^[A-Z0-9()_-]{1,20}$/, msg: 'letters, digits and ( ) _ - only' });
  const kind = r.oneOf('kind', ['TDS', 'TCS'] as const, true);
  const partyType = r.oneOf('partyType', ['SUPPLIER', 'CUSTOMER'] as const, true);
  const name = r.str('name', { min: 2, max: 120, required: true });
  const rate = r.decimal('ratePct', { dp: 4, max: '100', required: true });
  const noPan = r.decimal('ratePctNoPan', { dp: 4, max: '100', required: true });
  const thr = r.decimal('annualThreshold', { dp: 4 });
  const from = r.date('effectiveFrom', { required: true });
  if (kind === 'TDS' && partyType === 'CUSTOMER') r.fail('partyType', 'TDS is deducted from suppliers; use TCS for customers');
  if (rate && noPan && dec(noPan) < dec(rate)) r.fail('ratePctNoPan', 'the rate without a PAN cannot be lower than the normal rate');
  r.done();
  const dup = await tx.query(`SELECT 1 FROM compliance.tds_section WHERE code = $1 AND effective_from = $2::date`, [code, from]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', `section ${code} already has a rate from ${from}; choose a later date for a change`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.tds_section (tenant_id, id, code, kind, party_type, name, rate_pct, rate_no_pan_pct, annual_threshold, effective_from, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8::numeric, $9::date, $10)`,
    [id, code, kind, partyType, name, rate, noPan, thr ?? '0', from, userId ?? null],
  );
  await audit(tx, 'compliance.tds_section.create', 'compliance.tds_section', id, { code, kind, effectiveFrom: from });
  return (await listTdsSections(tx)).find((s) => s.id === id)!;
}

interface Applicable {
  id: string;
  code: string;
  ratePct: string;
  ratePctNoPan: string;
  annualThreshold: string;
}
/** The section of each code in force on a date, for one kind of party. */
async function sectionsOn(tx: Tx, kind: 'TDS' | 'TCS', partyType: 'SUPPLIER' | 'CUSTOMER', date: string): Promise<Applicable[]> {
  const r = await tx.query(
    `SELECT DISTINCT ON (code) id::text, code, rate_pct::text, rate_no_pan_pct::text, annual_threshold::text FROM compliance.tds_section
      WHERE kind = $1 AND party_type = $2 AND effective_from <= $3::date ORDER BY code, effective_from DESC`,
    [kind, partyType, date],
  );
  return r.rows.map((x) => ({ id: x.id, code: x.code, ratePct: x.rate_pct, ratePctNoPan: x.rate_no_pan_pct, annualThreshold: x.annual_threshold }));
}
const panOf = (pan: string | null, gstin: string | null): string | null => pan ?? (gstin && gstin.length === 15 ? gstin.slice(2, 12) : null);

export interface TdsEntryView {
  id: string;
  section: string;
  kind: 'TDS' | 'TCS';
  partyId: string;
  partyName: string;
  panMissing: boolean;
  docType: string;
  docNo: string;
  docDate: string;
  fyLabel: string;
  base: string;
  cumulativeBefore: string;
  deductOn: string;
  ratePct: string;
  amount: string;
}
const E_COLS = `e.id::text, s.code, s.kind, e.party_id::text, e.party_name, e.pan_missing, e.doc_type, e.doc_no, to_char(e.doc_date,'YYYY-MM-DD') AS d, e.fy_label, e.base_amount::text, e.cumulative_before::text, e.deduct_on::text, e.rate_pct::text, e.amount::text`;
const entryView = (x: Record<string, unknown>): TdsEntryView => ({
  id: x.id as string,
  section: x.code as string,
  kind: x.kind as 'TDS' | 'TCS',
  partyId: x.party_id as string,
  partyName: x.party_name as string,
  panMissing: x.pan_missing as boolean,
  docType: x.doc_type as string,
  docNo: x.doc_no as string,
  docDate: x.d as string,
  fyLabel: x.fy_label as string,
  base: x.base_amount as string,
  cumulativeBefore: x.cumulative_before as string,
  deductOn: x.deduct_on as string,
  ratePct: x.rate_pct as string,
  amount: x.amount as string,
});

async function record(
  tx: Tx,
  sec: Applicable,
  p: {
    partyType: 'SUPPLIER' | 'CUSTOMER';
    partyId: string;
    partyName: string;
    pan: string | null;
    docType: 'PURCHASE_BILL' | 'SALES_INVOICE';
    docId: string;
    docNo: string;
    docDate: string;
    base: string;
  },
  userId?: string,
): Promise<TdsEntryView | null> {
  const seen = await tx.query(`SELECT 1 FROM compliance.tds_entry WHERE section_id = $1 AND doc_type = $2 AND doc_id = $3`, [sec.id, p.docType, p.docId]);
  if (seen.rows[0]) return null;
  const fy = fyLabelOf(p.docDate);
  // the yearly total is per party and section CODE, so a rate change in mid-year does not restart it
  const cum = await tx.query<{ t: string }>(
    `SELECT coalesce(sum(e.base_amount), 0)::text AS t FROM compliance.tds_entry e JOIN compliance.tds_section s ON s.tenant_id = e.tenant_id AND s.id = e.section_id
      WHERE s.code = $1 AND e.party_id = $2 AND e.fy_label = $3`,
    [sec.code, p.partyId, fy],
  );
  const before = cum.rows[0]!.t;
  const res = tdsFor(sec, p.base, before, p.pan);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.tds_entry (tenant_id, id, section_id, party_type, party_id, party_name, party_pan, doc_type, doc_id, doc_no, doc_date, fy_label, base_amount, cumulative_before, deduct_on, rate_pct, pan_missing, amount, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12::numeric, $13::numeric, $14::numeric, $15::numeric, $16, $17::numeric, $18)`,
    [
      id,
      sec.id,
      p.partyType,
      p.partyId,
      p.partyName,
      p.pan,
      p.docType,
      p.docId,
      p.docNo,
      p.docDate,
      fy,
      p.base,
      before,
      res.deductOn,
      res.ratePct,
      res.panMissing,
      res.amount,
      userId ?? null,
    ],
  );
  const row = await tx.query(
    `SELECT ${E_COLS} FROM compliance.tds_entry e JOIN compliance.tds_section s ON s.tenant_id = e.tenant_id AND s.id = e.section_id WHERE e.id = $1`,
    [id],
  );
  return entryView(row.rows[0]!);
}

/** Count a purchase bill against every TDS section in force for suppliers that are marked for deduction. */
export async function recordTdsForBill(tx: Tx, bill: InBill, userId?: string): Promise<TdsEntryView[]> {
  const s = await getSettings(tx);
  if (!s.tdsEnabled) throw new DomainError('TDS_NOT_ENABLED', 'TDS / TCS is switched off in the compliance settings');
  if (!bill.tdsApplicable) return [];
  const out: TdsEntryView[] = [];
  for (const sec of await sectionsOn(tx, 'TDS', 'SUPPLIER', bill.date)) {
    const e = await record(
      tx,
      sec,
      {
        partyType: 'SUPPLIER',
        partyId: bill.supplierId,
        partyName: bill.supplierName,
        pan: panOf(bill.supplierPan, bill.supplierGstin),
        docType: 'PURCHASE_BILL',
        docId: bill.id,
        docNo: bill.number,
        docDate: bill.date,
        base: bill.taxable,
      },
      userId,
    );
    if (e) out.push(e);
  }
  return out;
}
/** Count a sales invoice against every TCS section in force for customers. Walk-in sales (no registered customer) cannot be tracked and are skipped. */
export async function recordTcsForInvoice(tx: Tx, inv: OutData['invoices'][number], userId?: string): Promise<TdsEntryView[]> {
  if (inv.status === 'CANCELLED' || !inv.customerId) return [];
  const out: TdsEntryView[] = [];
  for (const sec of await sectionsOn(tx, 'TCS', 'CUSTOMER', inv.date)) {
    const e = await record(
      tx,
      sec,
      {
        partyType: 'CUSTOMER',
        partyId: inv.customerId,
        partyName: inv.customerName ?? 'Customer',
        pan: panOf(null, inv.customerGstin),
        docType: 'SALES_INVOICE',
        docId: inv.id,
        docNo: inv.number,
        docDate: inv.date,
        base: inv.taxable,
      },
      userId,
    );
    if (e) out.push(e);
  }
  return out;
}
/** Sweep the period's bills and invoices in date order. Documents already counted are skipped, so running it twice changes nothing. */
export async function runTds(
  tx: Tx,
  inward: InData,
  outward: OutData,
  userId?: string,
): Promise<{ recorded: number; deducted: string; entries: TdsEntryView[] }> {
  const s = await getSettings(tx);
  if (!s.tdsEnabled) throw new DomainError('TDS_NOT_ENABLED', 'TDS / TCS is switched off in the compliance settings');
  const docs = [
    ...inward.bills.map((b) => ({ date: b.date, no: b.number, run: () => recordTdsForBill(tx, b, userId) })),
    ...outward.invoices.map((i) => ({ date: i.date, no: i.number, run: () => recordTcsForInvoice(tx, i, userId) })),
  ].sort((a, b) => (a.date === b.date ? (a.no < b.no ? -1 : 1) : a.date < b.date ? -1 : 1));
  const entries: TdsEntryView[] = [];
  for (const d of docs) entries.push(...(await d.run()));
  return {
    recorded: entries.length,
    deducted: toFixed(
      entries.reduce((a, e) => add(a, dec(e.amount)), 0n),
      2,
    ),
    entries,
  };
}
export async function previewTds(
  tx: Tx,
  f: { kind: 'TDS' | 'TCS'; partyId: string; amount: string; date: string; pan: string | null; section?: string },
): Promise<unknown> {
  assertId(f.partyId, 'party');
  const secs = (await sectionsOn(tx, f.kind, f.kind === 'TDS' ? 'SUPPLIER' : 'CUSTOMER', f.date)).filter((x) => !f.section || x.code === f.section);
  if (!secs.length) throw fieldError('section', 'no section in force on that date');
  const fy = fyLabelOf(f.date);
  const out = [];
  for (const sec of secs) {
    const cum = await tx.query<{ t: string }>(
      `SELECT coalesce(sum(e.base_amount), 0)::text AS t FROM compliance.tds_entry e JOIN compliance.tds_section s ON s.tenant_id = e.tenant_id AND s.id = e.section_id WHERE s.code = $1 AND e.party_id = $2 AND e.fy_label = $3`,
      [sec.code, f.partyId, fy],
    );
    out.push({ section: sec.code, cumulativeBefore: cum.rows[0]!.t, ...tdsFor(sec, f.amount, cum.rows[0]!.t, f.pan) });
  }
  return { fyLabel: fy, results: out };
}

export interface TdsReport {
  from: string;
  to: string;
  rows: {
    section: string;
    kind: string;
    partyId: string;
    partyName: string;
    documents: number;
    base: string;
    deductOn: string;
    amount: string;
    panMissing: boolean;
  }[];
  bySection: { section: string; kind: string; documents: number; base: string; amount: string }[];
  total: string;
  /** UC-206: TDS counted on purchase bills vs what payments actually withheld and posted to the TDS payable ledger (M06). `pending` is still to be withheld. */
  books: { computed: string; withheld: string; pending: string };
}
export async function tdsReport(tx: Tx, f: { from: string; to: string; kind?: string }): Promise<TdsReport> {
  const r = await tx.query(
    `SELECT s.code, s.kind, e.party_id::text, e.party_name, count(*)::int AS n, sum(e.base_amount)::text AS base, sum(e.deduct_on)::text AS ded, sum(e.amount)::text AS amt, bool_or(e.pan_missing) AS nopan
       FROM compliance.tds_entry e JOIN compliance.tds_section s ON s.tenant_id = e.tenant_id AND s.id = e.section_id
      WHERE e.doc_date BETWEEN $1::date AND $2::date AND ($3::text IS NULL OR s.kind = $3) GROUP BY s.code, s.kind, e.party_id, e.party_name ORDER BY s.code, e.party_name`,
    [f.from, f.to, f.kind ?? null],
  );
  const rows = r.rows.map((x) => ({
    section: x.code,
    kind: x.kind,
    partyId: x.party_id,
    partyName: x.party_name,
    documents: x.n,
    base: x.base,
    deductOn: x.ded,
    amount: x.amt,
    panMissing: x.nopan,
  }));
  const by = new Map<string, { section: string; kind: string; documents: number; base: bigint; amount: bigint }>();
  for (const x of rows) {
    const e = by.get(x.section) ?? { section: x.section, kind: x.kind, documents: 0, base: 0n, amount: 0n };
    e.documents += x.documents;
    e.base = add(e.base, dec(x.base));
    e.amount = add(e.amount, dec(x.amount));
    by.set(x.section, e);
  }
  let total = 0n;
  for (const e of by.values()) total = add(total, e.amount);
  const bk = await tx.query<{ c: string; w: string }>(
    `WITH b AS (
       SELECT e.doc_id, sum(e.amount) AS amt FROM compliance.tds_entry e JOIN compliance.tds_section s ON s.tenant_id = e.tenant_id AND s.id = e.section_id
        WHERE e.doc_type = 'PURCHASE_BILL' AND s.kind = 'TDS' AND e.doc_date BETWEEN $1::date AND $2::date GROUP BY e.doc_id)
     SELECT coalesce((SELECT sum(amt) FROM b), 0)::text AS c,
            coalesce((SELECT sum(a.tds_amount) FROM procurement.payment_allocation a WHERE a.bill_id IN (SELECT doc_id FROM b)), 0)::text AS w`,
    [f.from, f.to],
  );
  const computed = dec(bk.rows[0]!.c);
  const withheld = dec(bk.rows[0]!.w);
  return {
    from: f.from,
    to: f.to,
    books: { computed: toFixed(computed, 2), withheld: toFixed(withheld, 2), pending: toFixed(computed > withheld ? computed - withheld : 0n, 2) },
    rows,
    bySection: [...by.values()].map((e) => ({
      section: e.section,
      kind: e.kind,
      documents: e.documents,
      base: toFixed(e.base, 2),
      amount: toFixed(e.amount, 2),
    })),
    total: toFixed(total, 2),
  };
}
export async function listTdsEntries(tx: Tx, f: { from?: string; to?: string; partyId?: string } = {}): Promise<TdsEntryView[]> {
  const r = await tx.query(
    `SELECT ${E_COLS} FROM compliance.tds_entry e JOIN compliance.tds_section s ON s.tenant_id = e.tenant_id AND s.id = e.section_id
      WHERE ($1::date IS NULL OR e.doc_date >= $1) AND ($2::date IS NULL OR e.doc_date <= $2) AND ($3::uuid IS NULL OR e.party_id = $3) ORDER BY e.doc_date DESC, e.doc_no DESC LIMIT 500`,
    [f.from ?? null, f.to ?? null, f.partyId ?? null],
  );
  return r.rows.map(entryView);
}
export async function getTdsEntry(tx: Tx, id: string): Promise<TdsEntryView> {
  assertId(id, 'TDS entry');
  const r = await tx.query(
    `SELECT ${E_COLS} FROM compliance.tds_entry e JOIN compliance.tds_section s ON s.tenant_id = e.tenant_id AND s.id = e.section_id WHERE e.id = $1`,
    [id],
  );
  if (!r.rows[0]) throw notFound('TDS entry');
  return entryView(r.rows[0]);
}

/** UC-104: the TDS counted for each purchase bill (summed over sections). Used by M06 when it pays a bill; nothing is written here. Empty when TDS is switched off. */
export async function tdsDueForBills(tx: Tx, billIds: readonly string[]): Promise<{ billId: string; amount: string }[]> {
  if (billIds.length === 0 || !(await getSettings(tx)).tdsEnabled) return [];
  const r = await tx.query<{ doc_id: string; amount: string }>(
    `SELECT doc_id::text, sum(amount)::text AS amount FROM compliance.tds_entry WHERE doc_type = 'PURCHASE_BILL' AND doc_id = ANY($1::uuid[]) GROUP BY doc_id HAVING sum(amount) > 0`,
    [[...billIds]],
  );
  return r.rows.map((x) => ({ billId: x.doc_id, amount: x.amount }));
}
