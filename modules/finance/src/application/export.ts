import { createHash } from 'node:crypto';
import { DomainError, toFixed, dec, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { getCompanyProfile } from '#org';
import { buildGenericCsv, buildTallyXml, parseExport, parseMapping } from '../domain/finance-b.ts';
import type { ExportVoucher } from '../domain/finance-b.ts';
import { toCsv } from '../domain/finance.ts';
import { audit, emit } from './common.ts';

// UC-200 / UC-369 accounting export for the accountant: accounts are mapped to the names and codes of the accountant's own books, and the journals of a period are exported as generic CSV or as
// Tally import XML. The export is idempotent: the same period with the same content finds the first export (a checksum in the log), it is never made twice, and every export is audited.

export interface MappingRow {
  accountId: string;
  code: string;
  name: string;
  type: string;
  externalCode: string | null;
  externalName: string | null;
}
export async function listMappings(tx: Tx): Promise<MappingRow[]> {
  const r = await tx.query(
    `SELECT a.id::text AS account_id, a.code, a.name, a.type, m.external_code, m.external_name FROM finance.account a LEFT JOIN finance.export_mapping m ON m.tenant_id = a.tenant_id AND m.account_id = a.id ORDER BY a.code`,
  );
  return r.rows.map((x) => ({
    accountId: x.account_id,
    code: x.code,
    name: x.name,
    type: x.type,
    externalCode: x.external_code ?? null,
    externalName: x.external_name ?? null,
  }));
}
export async function saveMappings(tx: Tx, body: unknown): Promise<{ saved: number }> {
  const items = parseMapping(body);
  const known = await tx.query<{ id: string }>(`SELECT id::text FROM finance.account WHERE id = ANY($1::uuid[])`, [items.map((i) => i.accountId)]);
  const ok = new Set(known.rows.map((x) => x.id));
  for (const i of items) if (!ok.has(i.accountId)) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${i.accountId} not found`);
  for (const i of items)
    await tx.query(
      `INSERT INTO finance.export_mapping (tenant_id, account_id, external_code, external_name) VALUES (shared.current_tenant(), $1, $2, $3)
       ON CONFLICT (tenant_id, account_id) DO UPDATE SET external_code = $2, external_name = $3`,
      [i.accountId, i.externalCode, i.externalName],
    );
  await audit(tx, 'finance.export.mapping', 'finance.export_mapping', undefined, { accounts: items.length });
  return { saved: items.length };
}

const TYPE_OF_SOURCE: Record<string, string> = {
  'sales.invoice': 'Sales',
  'sales.return': 'Credit Note',
  'procurement.bill': 'Purchase',
  'procurement.grn': 'Journal',
  'procurement.payment': 'Payment',
  'procurement.return': 'Debit Note',
  'credit.receipt': 'Receipt',
};
const VOUCHER_TYPE: Record<string, string> = { JOURNAL: 'Journal', PAYMENT: 'Payment', RECEIPT: 'Receipt', CONTRA: 'Contra', OPENING: 'Journal' };

export interface ExportResult {
  id: string;
  format: 'GENERIC' | 'TALLY';
  from: string;
  to: string;
  rowCount: number;
  checksum: string;
  replay: boolean;
  fileName: string;
  contentType: string;
  content: string;
  unmappedAccounts: string[];
}
async function build(tx: Tx, format: 'GENERIC' | 'TALLY', from: string, to: string): Promise<{ vouchers: ExportVoucher[]; unmapped: string[] }> {
  const maps = new Map((await listMappings(tx)).map((m) => [m.accountId, m]));
  const r = await tx.query<{
    jid: string;
    d: string;
    source_type: string;
    purpose: string;
    narration: string | null;
    voucher_no: string | null;
    vkind: string | null;
    account_id: string;
    debit: string;
    credit: string;
  }>(
    `SELECT j.id::text AS jid, to_char(j.journal_date, 'YYYY-MM-DD') AS d, j.source_type, j.purpose, j.narration, v.voucher_no, v.kind AS vkind, jl.account_id::text, jl.debit::text, jl.credit::text
       FROM finance.journal j JOIN finance.journal_line jl ON jl.tenant_id = j.tenant_id AND jl.journal_id = j.id
       LEFT JOIN finance.voucher v ON v.tenant_id = j.tenant_id AND j.source_type = 'finance.voucher' AND v.id = j.source_id
      WHERE j.journal_date BETWEEN $1::date AND $2::date ORDER BY j.journal_date, j.created_at, j.id, jl.id`,
    [from, to],
  );
  const byJ = new Map<string, ExportVoucher>();
  const unmapped = new Set<string>();
  for (const x of r.rows) {
    const m = maps.get(x.account_id);
    if (!m || (format === 'TALLY' && !m.externalName && !m.externalCode)) unmapped.add(m ? `${m.code} ${m.name}` : x.account_id);
    const ledger = m?.externalName ?? m?.externalCode ?? (m ? m.name : x.account_id);
    const cur = byJ.get(x.jid) ?? {
      date: x.d,
      number: x.voucher_no ?? `${x.purpose}-${x.jid.slice(0, 8)}`,
      type: x.vkind ? (VOUCHER_TYPE[x.vkind] ?? 'Journal') : (TYPE_OF_SOURCE[x.source_type] ?? 'Journal'),
      narration: x.narration ?? x.purpose,
      entries: [],
    };
    cur.entries.push({ ledger, debit: toFixed(dec(x.debit), 2), credit: toFixed(dec(x.credit), 2) });
    byJ.set(x.jid, cur);
  }
  return { vouchers: [...byJ.values()], unmapped: [...unmapped].sort() };
}

export async function runExport(tx: Tx, body: unknown): Promise<ExportResult> {
  const p = parseExport(body);
  const { vouchers, unmapped } = await build(tx, p.format, p.from, p.to);
  const company = await getCompanyProfile(tx)
    .then((c) => c?.legalName ?? 'Company')
    .catch(() => 'Company');
  let content: string;
  let fileName: string;
  let contentType: string;
  if (p.format === 'TALLY') {
    content = buildTallyXml(company, vouchers);
    fileName = `tally-${p.from}-${p.to}.xml`;
    contentType = 'application/xml; charset=utf-8';
  } else {
    const g = buildGenericCsv(vouchers);
    content = toCsv(g.head, g.rows);
    fileName = `accounts-${p.from}-${p.to}.csv`;
    contentType = 'text/csv; charset=utf-8';
  }
  const checksum = createHash('sha256').update(content).digest('hex');
  const rowCount = vouchers.reduce((s, v) => s + v.entries.length, 0);
  const ins = await tx.query<{ id: string }>(
    `INSERT INTO finance.export_log (tenant_id, id, format, from_date, to_date, checksum, row_count, created_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4::date, $5, $6, $7)
     ON CONFLICT (tenant_id, format, from_date, to_date, checksum) DO NOTHING RETURNING id::text`,
    [uuidv7(), p.format, p.from, p.to, checksum, rowCount, tx.ctx.actorId],
  );
  let id: string;
  let replay = false;
  if (ins.rows[0]) {
    id = ins.rows[0].id;
    await audit(tx, 'finance.export.run', 'finance.export_log', id, { format: p.format, from: p.from, to: p.to, rows: rowCount });
    await emit(tx, 'finance.export_log', id, 'AccountingExported', { exportId: id, format: p.format });
  } else {
    replay = true;
    id = (
      await tx.query<{ id: string }>(
        `SELECT id::text FROM finance.export_log WHERE format = $1 AND from_date = $2::date AND to_date = $3::date AND checksum = $4`,
        [p.format, p.from, p.to, checksum],
      )
    ).rows[0]!.id;
  }
  return { id, format: p.format, from: p.from, to: p.to, rowCount, checksum, replay, fileName, contentType, content, unmappedAccounts: unmapped };
}
export async function listExports(tx: Tx): Promise<{ id: string; format: string; from: string; to: string; rowCount: number; createdAt: string }[]> {
  const r = await tx.query(
    `SELECT id::text, format, to_char(from_date, 'YYYY-MM-DD') AS f, to_char(to_date, 'YYYY-MM-DD') AS t, row_count, created_at FROM finance.export_log ORDER BY created_at DESC LIMIT 100`,
  );
  return r.rows.map((x) => ({ id: x.id, format: x.format, from: x.f, to: x.t, rowCount: x.row_count, createdAt: new Date(x.created_at).toISOString() }));
}
