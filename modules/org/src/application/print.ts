import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { PAPERS } from '../domain/org.ts';
import { PAPER_WIDTH_MM, PRINTABLE_DOC_TYPES, mandatoryVisibleErrors, parsePrintTemplate, validationError } from '../domain/org.ts';
import { audit, emit, staleVersion } from './common.ts';
import { getCompanyProfile } from './profile.ts';

// UC-043 Print template settings. A template is stored per document type; absent rows mean the defaults below. The preview renders SAMPLE data only, as a
// self-contained HTML string sized in millimetres (A4 210, A5 148, thermal 3-inch 80, thermal 2-inch 58). Every interpolated value is HTML-escaped.
// Real document PDFs (GET /documents/{type}/{id}/pdf) belong to the document modules; this renderer is what they will reuse.

export interface PrintTemplateView {
  docType: string;
  paper: (typeof PAPERS)[number];
  showLogo: boolean;
  showLicenceNumbers: boolean;
  showBatch: boolean;
  showExpiry: boolean;
  showHsn: boolean;
  showTerms: boolean;
  showUpiQr: boolean;
  terms: string | null;
  footer: string | null;
  version: number;
  isDefault: boolean;
  /** The Indian business date this template was last saved (null for a template that was never saved). */
  updatedAt: string | null;
}
const DEFAULT = (docType: string): PrintTemplateView => ({
  docType,
  paper: 'A4',
  showLogo: true,
  showLicenceNumbers: true,
  showBatch: true,
  showExpiry: true,
  showHsn: true,
  showTerms: true,
  showUpiQr: false,
  terms: null,
  footer: null,
  version: 0,
  isDefault: true,
  updatedAt: null,
});
const view = (r: Record<string, unknown>): PrintTemplateView => ({
  docType: r.doc_type as string,
  paper: r.paper as (typeof PAPERS)[number],
  showLogo: r.show_logo as boolean,
  showLicenceNumbers: r.show_licence_numbers as boolean,
  showBatch: r.show_batch as boolean,
  showExpiry: r.show_expiry as boolean,
  showHsn: r.show_hsn as boolean,
  showTerms: r.show_terms as boolean,
  showUpiQr: r.show_upi_qr as boolean,
  terms: r.terms as string | null,
  footer: r.footer as string | null,
  version: r.version as number,
  isDefault: false,
  updatedAt: (r.updated_day as string | null) ?? null,
});
/** A saved row whose values equal the built-in defaults (e.g. a template that was deleted and added back) is shown as Default, not Customised. */
const withDefaultFlag = (v: PrintTemplateView): PrintTemplateView => {
  const d = DEFAULT(v.docType);
  const same =
    v.paper === d.paper &&
    v.showLogo === d.showLogo &&
    v.showLicenceNumbers === d.showLicenceNumbers &&
    v.showBatch === d.showBatch &&
    v.showExpiry === d.showExpiry &&
    v.showHsn === d.showHsn &&
    v.showTerms === d.showTerms &&
    v.showUpiQr === d.showUpiQr &&
    (v.terms ?? '') === '' &&
    (v.footer ?? '') === '';
  return same ? { ...v, isDefault: true, updatedAt: null } : v;
};

export async function listPrintTemplates(tx: Tx): Promise<PrintTemplateView[]> {
  const r = await tx.query(
    `SELECT *, to_char(updated_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS updated_day FROM org.print_template WHERE removed_at IS NULL`,
  );
  const by = new Map(r.rows.map((x) => [x.doc_type as string, withDefaultFlag(view(x))]));
  const gone = new Set(await listRemovedPrintTypes(tx));
  return PRINTABLE_DOC_TYPES.filter((d) => !gone.has(d)).map((d) => by.get(d) ?? DEFAULT(d));
}
/** Document types whose template was deleted from the list. They still print with the default layout, and can be added back. */
export async function listRemovedPrintTypes(tx: Tx): Promise<string[]> {
  const r = await tx.query<{ doc_type: string }>(`SELECT doc_type FROM org.print_template WHERE removed_at IS NOT NULL ORDER BY doc_type`);
  return r.rows.map((x) => x.doc_type);
}
/** The template a document prints with: the saved one, else the built-in default (also for a removed type - documents must always print). */
export async function getPrintTemplate(tx: Tx, docType: string): Promise<PrintTemplateView> {
  const r = await tx.query(
    `SELECT *, to_char(updated_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS updated_day FROM org.print_template WHERE doc_type = $1`,
    [docType],
  );
  const row = r.rows[0];
  if (!row) return DEFAULT(docType);
  if (row.removed_at) return { ...DEFAULT(docType), version: row.version as number };
  return withDefaultFlag(view(row));
}

export async function savePrintTemplate(tx: Tx, body: unknown, expectedVersion: number): Promise<PrintTemplateView> {
  const input = parsePrintTemplate(body);
  const cur = await getPrintTemplate(tx, input.docType);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const next = { ...cur, ...stripUndefined(input) };
  // The rules for hidden fields apply to the MERGED template as well (a PUT that omits showHsn must not leave an old `false` in place).
  const bad = mandatoryVisibleErrors(next.docType, next);
  if (bad.length) throw validationError(bad);
  await tx.query(
    `INSERT INTO org.print_template (tenant_id, doc_type, paper, show_logo, show_licence_numbers, show_batch, show_expiry, show_hsn, show_terms, show_upi_qr, terms, footer, updated_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (tenant_id, doc_type) DO UPDATE SET paper = EXCLUDED.paper, show_logo = EXCLUDED.show_logo, show_licence_numbers = EXCLUDED.show_licence_numbers,
       show_batch = EXCLUDED.show_batch, show_expiry = EXCLUDED.show_expiry, show_hsn = EXCLUDED.show_hsn, show_terms = EXCLUDED.show_terms, show_upi_qr = EXCLUDED.show_upi_qr,
       terms = EXCLUDED.terms, footer = EXCLUDED.footer, removed_at = NULL, version = org.print_template.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [
      next.docType,
      next.paper,
      next.showLogo,
      next.showLicenceNumbers,
      next.showBatch,
      next.showExpiry,
      next.showHsn,
      next.showTerms,
      next.showUpiQr,
      next.terms,
      next.footer,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'org.print_template.save', 'org.print_template', undefined, { docType: next.docType, paper: next.paper });
  await emit(tx, 'org.print_template', tx.ctx.tenantId, 'PrintTemplateChanged', { docType: next.docType });
  return getPrintTemplate(tx, next.docType);
}
function printableType(body: unknown): string {
  const docType = (body as { docType?: unknown } | null)?.docType;
  if (typeof docType !== 'string' || !(PRINTABLE_DOC_TYPES as readonly string[]).includes(docType))
    throw validationError([{ field: 'docType', message: 'is not a printable document type' }]);
  return docType;
}
/**
 * Deletes a template from the Print list (customised or not). The row is kept, marked removed and reset to the defaults, so documents of that type still print with the
 * default layout; the type can be added back with restorePrintTemplate. Refused (INVALID_STATE) when it is already deleted.
 */
export async function deletePrintTemplate(tx: Tx, body: unknown): Promise<{ docType: string }> {
  const docType = printableType(body);
  const d = DEFAULT(docType);
  const up = await tx.query(
    `INSERT INTO org.print_template (tenant_id, doc_type, paper, show_logo, show_licence_numbers, show_batch, show_expiry, show_hsn, show_terms, show_upi_qr, terms, footer, updated_by, removed_at)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, NULL, $10, now())
     ON CONFLICT (tenant_id, doc_type) DO UPDATE SET paper = EXCLUDED.paper, show_logo = EXCLUDED.show_logo, show_licence_numbers = EXCLUDED.show_licence_numbers,
       show_batch = EXCLUDED.show_batch, show_expiry = EXCLUDED.show_expiry, show_hsn = EXCLUDED.show_hsn, show_terms = EXCLUDED.show_terms, show_upi_qr = EXCLUDED.show_upi_qr,
       terms = NULL, footer = NULL, removed_at = now(), version = org.print_template.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()
     WHERE org.print_template.removed_at IS NULL`,
    [docType, d.paper, d.showLogo, d.showLicenceNumbers, d.showBatch, d.showExpiry, d.showHsn, d.showTerms, d.showUpiQr, tx.ctx.actorId],
  );
  if (!up.rowCount) throw new DomainError('INVALID_STATE', 'this template is already deleted');
  await audit(tx, 'org.print_template.delete', 'org.print_template', undefined, { docType });
  await emit(tx, 'org.print_template', tx.ctx.tenantId, 'PrintTemplateChanged', { docType });
  return { docType };
}
/** Adds a deleted template back to the list, with the default layout. Refused (INVALID_STATE) when it is not deleted. */
export async function restorePrintTemplate(tx: Tx, body: unknown): Promise<PrintTemplateView> {
  const docType = printableType(body);
  const up = await tx.query(
    `UPDATE org.print_template SET removed_at = NULL, version = version + 1, updated_by = $2, updated_at = now() WHERE doc_type = $1 AND removed_at IS NOT NULL`,
    [docType, tx.ctx.actorId],
  );
  if (!up.rowCount) throw new DomainError('INVALID_STATE', 'this template is not deleted');
  await audit(tx, 'org.print_template.restore', 'org.print_template', undefined, { docType });
  await emit(tx, 'org.print_template', tx.ctx.tenantId, 'PrintTemplateChanged', { docType });
  return getPrintTemplate(tx, docType);
}
function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const esc = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface Preview {
  html: string;
  widthMm: number;
  paper: string;
}
/** Renders a sample document with the given (or stored) template so the layout can be judged before real documents exist. Never touches real documents. */
export async function renderPreview(tx: Tx, docType: string, override?: unknown): Promise<Preview> {
  if (!(PRINTABLE_DOC_TYPES as readonly string[]).includes(docType))
    throw new DomainError('VALIDATION_FAILED', 'docType: not a printable document type', {
      errors: [{ field: 'docType', message: 'not a printable document type' }],
    });
  const stored = await getPrintTemplate(tx, docType);
  const t = override ? { ...stored, ...stripUndefined(parsePrintTemplate({ docType, ...(override as object) })) } : stored;
  const co = await getCompanyProfile(tx).catch(() => null);
  const w = PAPER_WIDTH_MM[t.paper];
  const thermal = t.paper.startsWith('THERMAL');
  const rows = [
    { item: 'Sample NPK 19:19:19 (1 kg)', hsn: '3105', batch: 'B2611A', exp: '2028-10', qty: '2', rate: '120.00', amt: '240.00' },
    { item: 'Sample Seed Pack (500 g)', hsn: '1209', batch: 'S-77', exp: '2027-06', qty: '1', rate: '310.00', amt: '310.00' },
  ];
  const cols = ['Item', ...(t.showHsn ? ['HSN'] : []), ...(t.showBatch ? ['Batch'] : []), ...(t.showExpiry ? ['Exp'] : []), 'Qty', 'Rate', 'Amount'];
  const cell = (r: (typeof rows)[number]): string[] => [
    r.item,
    ...(t.showHsn ? [r.hsn] : []),
    ...(t.showBatch ? [r.batch] : []),
    ...(t.showExpiry ? [r.exp] : []),
    r.qty,
    r.rate,
    r.amt,
  ];
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(docType)} preview</title><style>
  @page{size:${w}mm auto;margin:0}
  body{margin:0;background:#fff;color:#000;font-family:${thermal ? 'monospace' : 'Arial,sans-serif'};font-size:${thermal ? 9 : 11}px}
  .sheet{width:${w}mm;max-width:${w}mm;box-sizing:border-box;padding:${thermal ? 3 : 10}mm;overflow:hidden}
  table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #999;padding:2px 3px;text-align:left;word-break:break-word}
  .c{text-align:center}.small{font-size:${thermal ? 8 : 9}px}.mono{font-family:monospace}
  </style></head><body><div class="sheet" data-paper="${esc(t.paper)}" data-width-mm="${w}">
  ${t.showLogo ? `<div class="c small">[LOGO]</div>` : ''}
  <div class="c"><strong>${esc(co?.legalName ?? 'Sample Agro Traders')}</strong><br>${esc(co?.address ?? 'Sample address, Sample town')}</div>
  <div class="c small">GSTIN: ${esc(co?.gstin ?? '27AAAAA0000A1Z5')}</div>
  <div class="c"><strong>${esc(docType.replace(/_/g, ' '))}</strong> &mdash; SAMPLE</div>
  <div class="small">No: ${esc('INV1/26/000001')} &nbsp; Date: ${esc('2026-11-03')}</div>
  ${t.showLicenceNumbers ? `<div class="small">Licence: FERT/0000/26 &nbsp; PEST/0000/26</div>` : ''}
  <table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr>${cell(r)
          .map((c) => `<td>${esc(c)}</td>`)
          .join('')}</tr>`,
    )
    .join('')}</tbody></table>
  <div class="small">Total: 550.00</div>
  ${t.showUpiQr ? `<div class="c small mono">[UPI QR placeholder]</div>` : ''}
  ${t.showTerms && t.terms ? `<div class="small"><strong>Terms</strong><br>${esc(t.terms)}</div>` : ''}
  ${t.footer ? `<div class="c small">${esc(t.footer)}</div>` : ''}
  </div></body></html>`;
  return { html, widthMm: w, paper: t.paper };
}
