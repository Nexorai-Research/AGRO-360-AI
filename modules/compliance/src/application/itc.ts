import { createHash } from 'node:crypto';
import { DomainError, Reader, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseCsv } from '../domain/csv.ts';
import { itcOfBills, matchGstr2b, normInvoiceNo, PERIOD_RE } from '../domain/returns.ts';
import type { B2bLine, InBill, ItcBill, ItcConfig, MatchRow } from '../domain/returns.ts';
import { GSTIN_PATTERN } from '../domain/tax.ts';
import { assertId, audit, fieldError, notFound } from './common.ts';
import { getSettings } from './settings.ts';

// UC-204 input tax credit: the register of what may be claimed (a person's decision, then the supplier's GSTIN, then blocked products and categories), the GSTR-2B import and the match of the books
// against it. Blocked credit is configuration (D2708-OD-03), never a built-in list.

export async function loadItcConfig(tx: Tx): Promise<ItcConfig> {
  const blocks = await tx.query(`SELECT kind, ref_id::text FROM compliance.itc_block WHERE active`);
  const decisions = await tx.query(`SELECT bill_id::text, decision, reason FROM compliance.itc_decision`);
  return {
    blockedSkus: new Set(blocks.rows.filter((b) => b.kind === 'SKU').map((b) => b.ref_id as string)),
    blockedCategories: new Set(blocks.rows.filter((b) => b.kind === 'CATEGORY').map((b) => b.ref_id as string)),
    decisions: new Map(decisions.rows.map((d) => [d.bill_id as string, { decision: d.decision as 'CLAIM' | 'BLOCK', reason: d.reason as string }])),
  };
}

// ---- blocked credit configuration ----------------------------------------------------------------------------------------------------------------
export interface ItcBlockView {
  id: string;
  kind: 'SKU' | 'CATEGORY';
  refId: string;
  name: string;
  reason: string;
}
export async function listItcBlocks(tx: Tx): Promise<ItcBlockView[]> {
  const r = await tx.query(
    `SELECT b.id::text, b.kind, b.ref_id::text, b.reason, coalesce(s.code || ' ' || s.name, c.name, '(removed)') AS name
       FROM compliance.itc_block b LEFT JOIN catalogue.sku s ON b.kind = 'SKU' AND s.tenant_id = b.tenant_id AND s.id = b.ref_id
       LEFT JOIN catalogue.category c ON b.kind = 'CATEGORY' AND c.tenant_id = b.tenant_id AND c.id = b.ref_id WHERE b.active ORDER BY b.created_at`,
  );
  return r.rows.map((x) => ({ id: x.id, kind: x.kind, refId: x.ref_id, name: x.name, reason: x.reason }));
}
export async function addItcBlock(tx: Tx, body: unknown, userId?: string): Promise<ItcBlockView> {
  const r = new Reader(body, ['kind', 'refId', 'reason']);
  const kind = r.oneOf('kind', ['SKU', 'CATEGORY'] as const, true);
  const refId = r.uuid('refId', { required: true });
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  const have = await tx.query(kind === 'SKU' ? `SELECT 1 FROM catalogue.sku WHERE id = $1` : `SELECT 1 FROM catalogue.category WHERE id = $1`, [refId]);
  if (!have.rows[0]) throw fieldError('refId', `${kind === 'SKU' ? 'product' : 'category'} not found`);
  const dup = await tx.query(`SELECT 1 FROM compliance.itc_block WHERE kind = $1 AND ref_id = $2 AND active`, [kind, refId]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', 'this product or category is already blocked');
  const id = uuidv7();
  await tx.query(`INSERT INTO compliance.itc_block (tenant_id, id, kind, ref_id, reason, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    id,
    kind,
    refId,
    reason,
    userId ?? null,
  ]);
  await audit(tx, 'compliance.itc_block.add', 'compliance.itc_block', id, { kind, refId });
  return (await listItcBlocks(tx)).find((b) => b.id === id)!;
}
export async function removeItcBlock(tx: Tx, id: string): Promise<{ id: string; removed: true }> {
  assertId(id, 'blocked credit');
  const u = await tx.query(`UPDATE compliance.itc_block SET active = false WHERE id = $1 AND active RETURNING id`, [id]);
  if (!u.rows[0]) throw notFound('blocked credit');
  await audit(tx, 'compliance.itc_block.remove', 'compliance.itc_block', id);
  return { id, removed: true };
}

/** A person's decision on one purchase bill: claim it (overrides the configuration) or block it, with the reason. */
export async function decideBill(tx: Tx, billId: string, body: unknown, userId?: string): Promise<{ billId: string; decision: string; reason: string }> {
  assertId(billId, 'purchase bill');
  const r = new Reader(body, ['decision', 'reason']);
  const decision = r.oneOf('decision', ['CLAIM', 'BLOCK'] as const, true);
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  const bill = await tx.query(`SELECT 1 FROM procurement.purchase_bill WHERE id = $1 AND status = 'POSTED'`, [billId]);
  if (!bill.rows[0]) throw notFound('purchase bill');
  await tx.query(
    `INSERT INTO compliance.itc_decision (tenant_id, id, bill_id, decision, reason, decided_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, bill_id) DO UPDATE SET decision = EXCLUDED.decision, reason = EXCLUDED.reason, decided_by = EXCLUDED.decided_by, decided_at = now()`,
    [uuidv7(), billId, decision, reason, userId ?? null],
  );
  await audit(tx, 'compliance.itc_decision.set', 'compliance.itc_decision', billId, { decision });
  return { billId, decision: decision!, reason: reason! };
}

// ---- register -----------------------------------------------------------------------------------------------------------------------------------
export interface ItcRegister {
  rows: ItcBill[];
  totals: { tax: string; eligible: string; blocked: string };
}
export async function itcRegister(tx: Tx, bills: readonly InBill[]): Promise<ItcRegister> {
  const rows = itcOfBills(bills, await loadItcConfig(tx));
  const total = (f: (b: ItcBill) => string[]): string =>
    toFixed(
      rows.flatMap(f).reduce((a, v) => add(a, dec(v)), 0n),
      2,
    );
  return {
    rows,
    totals: {
      tax: total((b) => [b.tax]),
      eligible: total((b) => [b.eligible.cgst, b.eligible.sgst, b.eligible.igst]),
      blocked: total((b) => [b.blocked.cgst, b.blocked.sgst, b.blocked.igst]),
    },
  };
}

// ---- GSTR-2B import --------------------------------------------------------------------------------------------------------------------------------
const HEAD: Record<keyof B2bLine, string[]> = {
  supplierGstin: ['gstin', 'ctin', 'suppliergstin', 'gstinofsupplier', 'gstinsupplier'],
  invoiceNo: ['invoice', 'invoiceno', 'invoicenumber', 'inum', 'billno'],
  invoiceDate: ['date', 'invoicedate', 'dt', 'idt'],
  taxable: ['taxable', 'taxablevalue', 'txval'],
  cgst: ['cgst', 'centraltax', 'camt'],
  sgst: ['sgst', 'statetax', 'samt', 'sgstutgst'],
  igst: ['igst', 'integratedtax', 'iamt'],
};
const norm = (h: string): string => h.toLowerCase().replace(/[^a-z0-9]/g, '');
const num = (v: unknown): string => {
  const s = String(v ?? '0')
    .replace(/,/g, '')
    .trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? s : 'x';
};
const isoDate = (v: string): string | null => {
  const t = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(t);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
export interface ParsedB2b {
  lines: B2bLine[];
  rejected: { row: number; reason: string }[];
}
/** The portal's JSON (data.docdata.b2b) or a flat CSV/Excel export with the usual column names. Rows that cannot be read are listed, never guessed. */
export function parseGstr2b(content: string): ParsedB2b {
  const lines: B2bLine[] = [];
  const rejected: { row: number; reason: string }[] = [];
  const push = (row: number, o: { g: unknown; n: unknown; d: unknown; t: unknown; c: unknown; s: unknown; i: unknown }): void => {
    const g = String(o.g ?? '')
      .trim()
      .toUpperCase();
    const n = String(o.n ?? '').trim();
    if (!GSTIN_PATTERN.test(g)) {
      rejected.push({ row, reason: `supplier GSTIN "${g}" is not valid` });
      return;
    }
    if (!n) {
      rejected.push({ row, reason: 'invoice number is empty' });
      return;
    }
    const amounts = [num(o.t), num(o.c), num(o.s), num(o.i)];
    if (amounts.includes('x')) {
      rejected.push({ row, reason: 'an amount is not a number' });
      return;
    }
    lines.push({
      supplierGstin: g,
      invoiceNo: n,
      invoiceDate: o.d ? isoDate(String(o.d)) : null,
      taxable: amounts[0]!,
      cgst: amounts[1]!,
      sgst: amounts[2]!,
      igst: amounts[3]!,
    });
  };
  const text = content.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    let j: unknown;
    try {
      j = JSON.parse(text);
    } catch {
      throw fieldError('content', 'is not valid JSON');
    }
    const root = (Array.isArray(j) ? {} : j) as Record<string, unknown>;
    const docdata = ((root.data as Record<string, unknown> | undefined)?.docdata ?? root.docdata ?? root) as Record<string, unknown>;
    const b2b = docdata.b2b ?? (Array.isArray(j) ? j : null);
    if (!Array.isArray(b2b)) throw fieldError('content', 'has no b2b section (expected data.docdata.b2b)');
    let k = 0;
    for (const sup of b2b as Record<string, unknown>[]) {
      const invs = sup.inv as Record<string, unknown>[] | undefined;
      if (Array.isArray(invs))
        for (const v of invs) {
          k++;
          const items = Array.isArray(v.itms) ? (v.itms as { itm_det?: Record<string, unknown> }[]) : [];
          const sumItems = (key: string): string =>
            toFixed(
              items.reduce((a, it) => add(a, dec(num(it.itm_det?.[key]) === 'x' ? '0' : num(it.itm_det?.[key]))), 0n),
              2,
            );
          push(k, {
            g: sup.ctin,
            n: v.inum,
            d: v.dt ?? v.idt,
            t: v.txval ?? (items.length ? sumItems('txval') : 0),
            c: v.cgst ?? (items.length ? sumItems('camt') : 0),
            s: v.sgst ?? (items.length ? sumItems('samt') : 0),
            i: v.igst ?? (items.length ? sumItems('iamt') : 0),
          });
        }
      else {
        k++;
        push(k, {
          g: sup.ctin ?? sup.gstin,
          n: sup.inum ?? sup.invoice,
          d: sup.dt ?? sup.date,
          t: sup.txval ?? sup.taxable,
          c: sup.cgst,
          s: sup.sgst,
          i: sup.igst,
        });
      }
    }
    return { lines, rejected };
  }
  const rows = parseCsv(text);
  if (rows.length < 2) throw fieldError('content', 'needs a header row and at least one invoice');
  const head = rows[0]!.map(norm);
  const col = {} as Record<keyof B2bLine, number>;
  for (const key of Object.keys(HEAD) as (keyof B2bLine)[]) {
    col[key] = head.findIndex((h) => HEAD[key].includes(h));
    if (col[key] < 0 && (key === 'supplierGstin' || key === 'invoiceNo'))
      throw fieldError('content', `the header has no ${key === 'supplierGstin' ? 'GSTIN' : 'invoice number'} column`);
  }
  rows.slice(1).forEach((c, idx) => {
    const at = (k: keyof B2bLine): string | undefined => (col[k] >= 0 ? c[col[k]] : undefined);
    push(idx + 2, { g: at('supplierGstin'), n: at('invoiceNo'), d: at('invoiceDate'), t: at('taxable'), c: at('cgst'), s: at('sgst'), i: at('igst') });
  });
  return { lines, rejected };
}

export async function importGstr2b(
  tx: Tx,
  body: unknown,
  userId?: string,
): Promise<{ id: string; period: string; imported: number; duplicates: number; rejected: { row: number; reason: string }[] }> {
  const r = new Reader(body, ['period', 'fileName', 'content']);
  const period = r.str('period', { min: 7, max: 7, required: true, pattern: PERIOD_RE, msg: 'must be a month as YYYY-MM' });
  const fileName = r.str('fileName', { min: 1, max: 200, required: true });
  const content = r.str('content', { min: 2, max: 5_000_000, required: true });
  r.done();
  const checksum = createHash('sha256').update(content!).digest('hex');
  const seen = await tx.query(`SELECT id::text, period FROM compliance.gstr2b_import WHERE checksum = $1`, [checksum]);
  if (seen.rows[0]) throw new DomainError('DUPLICATE_IMPORT', `this file was already imported for ${seen.rows[0].period}`, { importId: seen.rows[0].id });
  const parsed = parseGstr2b(content!);
  if (!parsed.lines.length)
    throw new DomainError('VALIDATION_FAILED', 'content: no readable invoice rows', {
      errors: [{ field: 'content', message: 'no readable invoice rows' }],
      rejected: parsed.rejected,
    });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.gstr2b_import (tenant_id, id, period, file_name, checksum, line_count, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [id, period, fileName, checksum, parsed.lines.length, userId ?? null],
  );
  let imported = 0;
  for (const l of parsed.lines) {
    const ins = await tx.query(
      `INSERT INTO compliance.gstr2b_line (tenant_id, id, import_id, period, supplier_gstin, invoice_no, invoice_norm, invoice_date, taxable, cgst, sgst, igst)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::date, $8::numeric, $9::numeric, $10::numeric, $11::numeric) ON CONFLICT DO NOTHING RETURNING id`,
      [uuidv7(), id, period, l.supplierGstin, l.invoiceNo, normInvoiceNo(l.invoiceNo), l.invoiceDate, l.taxable, l.cgst, l.sgst, l.igst],
    );
    if (ins.rows[0]) imported++;
  }
  await audit(tx, 'compliance.gstr2b.import', 'compliance.gstr2b_import', id, { period, imported, rejected: parsed.rejected.length });
  return { id, period: period!, imported, duplicates: parsed.lines.length - imported, rejected: parsed.rejected };
}
export async function listImports(tx: Tx): Promise<{ id: string; period: string; fileName: string; lineCount: number; createdAt: string }[]> {
  const r = await tx.query(
    `SELECT id::text, period, file_name, line_count, created_at FROM compliance.gstr2b_import ORDER BY period DESC, created_at DESC LIMIT 100`,
  );
  return r.rows.map((x) => ({ id: x.id, period: x.period, fileName: x.file_name, lineCount: x.line_count, createdAt: (x.created_at as Date).toISOString() }));
}

export interface ItcReconciliation {
  period: string;
  tolerance: string;
  imported: boolean;
  rows: MatchRow[];
  counts: Record<MatchRow['status'], number>;
}
/** `windowBills` are the bills of the month and the months before it (so a late-reported invoice still matches); `periodBillIds` are the ones that belong to the month itself. */
export async function reconcileGstr2b(tx: Tx, period: string, windowBills: readonly InBill[], periodBillIds: ReadonlySet<string>): Promise<ItcReconciliation> {
  const s = await getSettings(tx);
  const lines = await tx.query(
    `SELECT supplier_gstin, invoice_no, to_char(invoice_date,'YYYY-MM-DD') AS d, taxable::text, cgst::text, sgst::text, igst::text FROM compliance.gstr2b_line WHERE period = $1`,
    [period],
  );
  const portal: B2bLine[] = lines.rows.map((x) => ({
    supplierGstin: x.supplier_gstin,
    invoiceNo: x.invoice_no,
    invoiceDate: x.d ?? null,
    taxable: x.taxable,
    cgst: x.cgst,
    sgst: x.sgst,
    igst: x.igst,
  }));
  const itc = itcOfBills(windowBills, await loadItcConfig(tx));
  const rows = matchGstr2b(itc, periodBillIds, portal, s.itcTolerance);
  const counts: Record<MatchRow['status'], number> = { MATCHED: 0, MISMATCH: 0, MISSING_IN_2B: 0, MISSING_IN_BOOKS: 0 };
  for (const x of rows) counts[x.status]++;
  return { period, tolerance: s.itcTolerance, imported: portal.length > 0, rows, counts };
}
