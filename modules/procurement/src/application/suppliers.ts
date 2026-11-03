import { DomainError, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive, assertPostingDateOpen, financialYearLabelFor, fyLabel } from '#org';
import { postJournal } from '#finance';
import { SUPPLIER_STATUSES, addDays, maskAccount, normInvoice, normName, parseBank, parseContact, parseReason, parseSupplier } from '../domain/procurement.ts';
import type { Access } from './common.ts';
import { audit, businessToday, emit, fieldError, ilike, nextCounter, notFound, staleVersion, lock, assertId } from './common.ts';

// UC-091 supplier master, UC-092 contacts and bank details. A supplier is a sub-ledger party: its ledger is the journal lines that carry its id (M10), never a column here.

export interface SupplierView {
  id: string;
  code: string;
  name: string;
  type: string;
  gstin: string | null;
  pan: string | null;
  stateCode: string;
  address: string | null;
  creditDays: number;
  creditLimit: string;
  leadTimeDays: number | null;
  paymentTerms: string | null;
  brandIds: string[];
  tdsApplicable: boolean;
  tcsApplicable: boolean;
  status: string;
  statusReason: string | null;
  version: number;
}
const COLS = `id, code, name, type, gstin, pan, state_code, address, credit_days, credit_limit::text AS credit_limit, lead_time_days, payment_terms, brand_ids::text[] AS brand_ids,
  tds_applicable, tcs_applicable, status, status_reason, version`;
const view = (r: Record<string, unknown>): SupplierView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  type: r.type as string,
  gstin: r.gstin as string | null,
  pan: r.pan as string | null,
  stateCode: r.state_code as string,
  address: r.address as string | null,
  creditDays: r.credit_days as number,
  creditLimit: r.credit_limit as string,
  leadTimeDays: r.lead_time_days as number | null,
  paymentTerms: r.payment_terms as string | null,
  brandIds: (r.brand_ids as string[] | null) ?? [],
  tdsApplicable: r.tds_applicable as boolean,
  tcsApplicable: r.tcs_applicable as boolean,
  status: r.status as string,
  statusReason: r.status_reason as string | null,
  version: r.version as number,
});

export async function listSuppliers(tx: Tx, f: { q?: string; status?: string; limit?: number } = {}): Promise<SupplierView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.status) {
    if (!(SUPPLIER_STATUSES as readonly string[]).includes(f.status)) throw fieldError('status', `must be one of ${SUPPLIER_STATUSES.join(', ')}`);
    p.push(f.status);
    where.push(`status = $${p.length}`);
  }
  if (f.q?.trim()) {
    p.push(ilike(f.q.trim()));
    where.push(`(name ILIKE $${p.length} OR code ILIKE $${p.length} OR gstin ILIKE $${p.length})`);
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(
    `SELECT ${COLS} FROM procurement.supplier ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name LIMIT $${p.length}`,
    p,
  );
  return r.rows.map(view);
}
export async function getSupplier(tx: Tx, id: string): Promise<SupplierView> {
  assertId(id, 'supplier');
  const r = await tx.query(`SELECT ${COLS} FROM procurement.supplier WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('supplier');
  return view(r.rows[0]);
}

async function duplicates(
  tx: Tx,
  p: { gstin?: string | null; nameNorm?: string; exceptId?: string },
): Promise<{ id: string; code: string; name: string; reason: string }[]> {
  const out: { id: string; code: string; name: string; reason: string }[] = [];
  if (p.gstin) {
    const r = await tx.query(`SELECT id, code, name FROM procurement.supplier WHERE gstin = $1 AND ($2::uuid IS NULL OR id <> $2)`, [
      p.gstin,
      p.exceptId ?? null,
    ]);
    for (const x of r.rows) out.push({ id: x.id, code: x.code, name: x.name, reason: 'same GSTIN' });
  }
  if (p.nameNorm) {
    const r = await tx.query(`SELECT id, code, name FROM procurement.supplier WHERE name_norm = $1 AND ($2::uuid IS NULL OR id <> $2)`, [
      p.nameNorm,
      p.exceptId ?? null,
    ]);
    for (const x of r.rows) if (!out.some((o) => o.id === x.id)) out.push({ id: x.id, code: x.code, name: x.name, reason: 'same name' });
  }
  return out;
}

/** UC-091: create a supplier (duplicate GSTIN or name warns until confirmed) and, with an opening balance, its opening journal so the ledger starts at the right figure. */
export async function createSupplier(tx: Tx, body: unknown): Promise<SupplierView> {
  const input = parseSupplier(body, 'create');
  await lock(tx, 'supplier');
  const dups = await duplicates(tx, { gstin: input.gstin ?? null, nameNorm: normName(input.name) });
  if (dups.length && !input.confirmDuplicate)
    throw new DomainError('DUPLICATE_WARNING', 'a supplier with the same GSTIN or name exists; send confirmDuplicate=true to create it anyway', {
      matches: dups,
    });
  const id = uuidv7();
  const code = `SUP-${String(await nextCounter(tx, 'SUPPLIER')).padStart(5, '0')}`;
  await tx.query(
    `INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, type, gstin, pan, state_code, address, credit_days, credit_limit, lead_time_days, payment_terms, brand_ids, tds_applicable, tcs_applicable, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::numeric, $12, $13, $14::uuid[], $15, $16, $17)`,
    [
      id,
      code,
      input.name,
      normName(input.name),
      input.type ?? 'COMPANY',
      input.gstin ?? null,
      input.pan ?? null,
      input.stateCode,
      input.address ?? null,
      input.creditDays ?? 0,
      input.creditLimit ?? '0',
      input.leadTimeDays ?? null,
      input.paymentTerms ?? null,
      input.brandIds ?? [],
      input.tdsApplicable ?? false,
      input.tcsApplicable ?? false,
      tx.ctx.actorId,
    ],
  );
  let opening = '0.0000';
  if (input.openingBalance && dec(input.openingBalance) > 0n) {
    opening = toFixed(dec(input.openingBalance), 4);
    await postOpening(tx, {
      supplierId: id,
      branchId: input.openingBranchId!,
      amount: opening,
      date: input.openingBalanceDate ?? (await businessToday(tx)),
      creditDays: input.creditDays ?? 0,
    });
  }
  await audit(tx, 'procurement.supplier.create', 'procurement.supplier', id, { code, name: input.name, openingBalance: opening });
  await emit(tx, 'Supplier', id, 'SupplierCreated', { supplierId: id, code });
  return getSupplier(tx, id);
}

/** The opening balance is a posted bill-like row (kind OPENING) plus a journal Dr opening-balance equity / Cr payables for the supplier, so ageing and payments treat it like any bill. */
async function postOpening(tx: Tx, p: { supplierId: string; branchId: string; amount: string; date: string; creditDays: number }): Promise<void> {
  await assertBranchActive(tx, p.branchId);
  await assertPostingDateOpen(tx, p.date);
  const billId = uuidv7();
  const fy = (await financialYearLabelFor(tx, p.date)) ?? fyLabel(p.date);
  await tx.query(
    `INSERT INTO procurement.purchase_bill (tenant_id, id, kind, supplier_id, branch_id, supplier_invoice_no, invoice_norm, invoice_date, due_date, fy_label, status, match_status,
        intra_state, subtotal, total, posted_by, posted_at, created_by)
     VALUES (shared.current_tenant(), $1, 'OPENING', $2, $3, 'OPENING BALANCE', $4, $5::date, $6::date, $7, 'POSTED', 'MATCHED', true, $8::numeric, $8::numeric, $9, now(), $9)`,
    [billId, p.supplierId, p.branchId, normInvoice('OPENING BALANCE'), p.date, addDays(p.date, p.creditDays), fy, p.amount, tx.ctx.actorId],
  );
  await postJournal(tx, {
    journalDate: p.date,
    sourceType: 'procurement.bill',
    sourceId: billId,
    purpose: 'OPENING',
    lines: [
      { accountCode: '3020', debit: p.amount, branchId: p.branchId },
      { accountCode: '2010', credit: p.amount, branchId: p.branchId, partyType: 'SUPPLIER', partyId: p.supplierId },
    ],
  });
}

export async function updateSupplier(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<SupplierView> {
  const input = parseSupplier(body, 'update');
  const cur = await tx.query(`SELECT ${COLS} FROM procurement.supplier WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur.rows[0]) throw notFound('supplier');
  const before = view(cur.rows[0]);
  if (before.version !== expectedVersion) throw staleVersion(before.version);
  const gstin = input.gstin !== undefined ? input.gstin : before.gstin;
  const state = input.stateCode ?? before.stateCode;
  if (gstin && gstin.slice(0, 2) !== state) throw fieldError('gstin', `the GSTIN state (${gstin.slice(0, 2)}) does not match the state ${state}`);
  const name = input.name ?? before.name;
  if ((input.gstin && input.gstin !== before.gstin) || (input.name && normName(input.name) !== normName(before.name))) {
    const dups = await duplicates(tx, { gstin: input.gstin !== before.gstin ? gstin : null, nameNorm: input.name ? normName(name) : undefined, exceptId: id });
    if (dups.length && !input.confirmDuplicate)
      throw new DomainError('DUPLICATE_WARNING', 'a supplier with the same GSTIN or name exists; send confirmDuplicate=true to save anyway', { matches: dups });
  }
  const set: string[] = [];
  const p: unknown[] = [id];
  const add = (col: string, v: unknown, cast = ''): void => {
    p.push(v);
    set.push(`${col} = $${p.length}${cast}`);
  };
  if (input.name !== undefined) {
    add('name', input.name);
    add('name_norm', normName(input.name));
  }
  if (input.type !== undefined) add('type', input.type);
  if (input.gstin !== undefined) add('gstin', input.gstin);
  if (input.pan !== undefined) add('pan', input.pan);
  if (input.stateCode !== undefined) add('state_code', input.stateCode);
  if (input.address !== undefined) add('address', input.address);
  if (input.creditDays !== undefined) add('credit_days', input.creditDays);
  if (input.creditLimit !== undefined) add('credit_limit', input.creditLimit, '::numeric');
  if (input.leadTimeDays !== undefined) add('lead_time_days', input.leadTimeDays);
  if (input.paymentTerms !== undefined) add('payment_terms', input.paymentTerms);
  if (input.brandIds !== undefined) add('brand_ids', input.brandIds, '::uuid[]');
  if (input.tdsApplicable !== undefined) add('tds_applicable', input.tdsApplicable);
  if (input.tcsApplicable !== undefined) add('tcs_applicable', input.tcsApplicable);
  await tx.query(`UPDATE procurement.supplier SET ${set.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, p);
  const after = await getSupplier(tx, id);
  const changed = Object.keys(input).filter((k) => k !== 'confirmDuplicate');
  await audit(tx, 'procurement.supplier.update', 'procurement.supplier', id, { fields: changed });
  await emit(tx, 'Supplier', id, 'SupplierUpdated', { supplierId: id, fields: changed }, after.version);
  return after;
}

/** ACTIVE <-> INACTIVE <-> BLOCKED. A BLOCKED supplier cannot receive new orders (D2703 section 3); history is kept. A reason is mandatory for BLOCKED and INACTIVE. */
export async function setSupplierStatus(tx: Tx, id: string, body: unknown): Promise<SupplierView> {
  const o = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const status = o.status;
  if (typeof status !== 'string' || !(SUPPLIER_STATUSES as readonly string[]).includes(status))
    throw fieldError('status', `must be one of ${SUPPLIER_STATUSES.join(', ')}`);
  const reason = status === 'ACTIVE' ? null : parseReason({ reason: o.reason });
  const cur = await tx.query<{ status: string; code: string }>(`SELECT status, code FROM procurement.supplier WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur.rows[0]) throw notFound('supplier');
  if (cur.rows[0].status === status) return getSupplier(tx, id);
  await tx.query(`UPDATE procurement.supplier SET status = $2, status_reason = $3, version = version + 1, updated_at = now() WHERE id = $1`, [
    id,
    status,
    reason,
  ]);
  await audit(tx, 'procurement.supplier.status', 'procurement.supplier', id, { from: cur.rows[0].status, to: status, reason });
  if (status === 'BLOCKED') await emit(tx, 'Supplier', id, 'SupplierBlocked', { supplierId: id, code: cur.rows[0].code });
  return getSupplier(tx, id);
}

/** Loads a supplier for a document and refuses one that cannot trade now (blocked / inactive). */
export async function requireActiveSupplier(tx: Tx, id: string): Promise<{ id: string; stateCode: string; creditDays: number; name: string; code: string }> {
  const r = await tx.query(`SELECT id, state_code, credit_days, status, name, code FROM procurement.supplier WHERE id = $1`, [id]);
  const s = r.rows[0];
  if (!s) throw notFound('supplier');
  if (s.status === 'BLOCKED') throw new DomainError('SUPPLIER_BLOCKED', `supplier ${s.code} is blocked`, { supplierId: id });
  if (s.status !== 'ACTIVE') throw new DomainError('SUPPLIER_INACTIVE', `supplier ${s.code} is not active`, { supplierId: id });
  return { id: s.id, stateCode: s.state_code, creditDays: s.credit_days, name: s.name, code: s.code };
}

// ---- contacts ---------------------------------------------------------------------------------------------------------------------------
export interface ContactView {
  id: string;
  role: string;
  name: string;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
}
export async function listContacts(tx: Tx, supplierId: string): Promise<ContactView[]> {
  await getSupplier(tx, supplierId);
  const r = await tx.query(
    `SELECT id, role, name, phone, email, is_primary FROM procurement.supplier_contact WHERE supplier_id = $1 ORDER BY is_primary DESC, created_at`,
    [supplierId],
  );
  return r.rows.map((x) => ({ id: x.id, role: x.role, name: x.name, phone: x.phone, email: x.email, isPrimary: x.is_primary }));
}
export async function addContact(tx: Tx, supplierId: string, body: unknown): Promise<ContactView> {
  const input = parseContact(body);
  await getSupplier(tx, supplierId);
  const id = uuidv7();
  if (input.isPrimary) await tx.query(`UPDATE procurement.supplier_contact SET is_primary = false WHERE supplier_id = $1`, [supplierId]);
  await tx.query(
    `INSERT INTO procurement.supplier_contact (tenant_id, id, supplier_id, role, name, phone, email, is_primary) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [id, supplierId, input.role, input.name, input.phone, input.email, input.isPrimary],
  );
  await audit(tx, 'procurement.supplier.contact.add', 'procurement.supplier', supplierId, { contactId: id, role: input.role });
  return (await listContacts(tx, supplierId)).find((c) => c.id === id)!;
}
export async function removeContact(tx: Tx, supplierId: string, contactId: string): Promise<void> {
  const r = await tx.query(`DELETE FROM procurement.supplier_contact WHERE id = $1 AND supplier_id = $2`, [contactId, supplierId]);
  if (!r.rowCount) throw notFound('contact');
  await audit(tx, 'procurement.supplier.contact.remove', 'procurement.supplier', supplierId, { contactId });
}

// ---- bank accounts (UC-092: sensitive, maker-checker, audited) -------------------------------------------------------------------------
export interface BankView {
  id: string;
  accountName: string;
  accountNo: string; // masked unless the caller may see it
  ifsc: string;
  bankName: string | null;
  status: string;
  createdBy: string;
  verifiedBy: string | null;
}
const BCOLS = `id, account_name, account_no, ifsc, bank_name, status, created_by, verified_by`;
const bview = (r: Record<string, unknown>, a: Access): BankView => ({
  id: r.id as string,
  accountName: r.account_name as string,
  accountNo: a.canSeeBank ? (r.account_no as string) : maskAccount(r.account_no as string),
  ifsc: r.ifsc as string,
  bankName: r.bank_name as string | null,
  status: r.status as string,
  createdBy: r.created_by as string,
  verifiedBy: r.verified_by as string | null,
});
export async function listBanks(tx: Tx, supplierId: string, access: Access): Promise<BankView[]> {
  await getSupplier(tx, supplierId);
  const r = await tx.query(`SELECT ${BCOLS} FROM procurement.supplier_bank WHERE supplier_id = $1 ORDER BY created_at`, [supplierId]);
  return r.rows.map((x) => bview(x, access));
}
/** A new account starts PENDING: payments only go to a VERIFIED account, verified by someone other than the person who added it (fraud control). */
export async function addBank(tx: Tx, supplierId: string, body: unknown, access: Access): Promise<BankView> {
  const input = parseBank(body);
  await getSupplier(tx, supplierId);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO procurement.supplier_bank (tenant_id, id, supplier_id, account_name, account_no, ifsc, bank_name, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [id, supplierId, input.accountName, input.accountNo, input.ifsc, input.bankName, tx.ctx.actorId],
  );
  await audit(tx, 'procurement.supplier.bank.add', 'procurement.supplier', supplierId, { bankId: id, ifsc: input.ifsc, account: maskAccount(input.accountNo) });
  await emit(tx, 'Supplier', supplierId, 'SupplierBankChanged', { supplierId, bankId: id, change: 'ADDED' });
  return (await listBanks(tx, supplierId, access)).find((b) => b.id === id)!;
}
export async function verifyBank(tx: Tx, supplierId: string, bankId: string, access: Access): Promise<BankView> {
  const cur = await tx.query<{ status: string; created_by: string }>(
    `SELECT status, created_by FROM procurement.supplier_bank WHERE id = $1 AND supplier_id = $2 FOR UPDATE`,
    [bankId, supplierId],
  );
  const b = cur.rows[0];
  if (!b) throw notFound('bank account');
  if (b.status !== 'PENDING') throw new DomainError('INVALID_STATE', `the account is ${b.status.toLowerCase()}, not pending`);
  if (b.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL', 'the person who added a bank account cannot verify it');
  await tx.query(`UPDATE procurement.supplier_bank SET status = 'VERIFIED', verified_by = $2, verified_at = now() WHERE id = $1`, [bankId, tx.ctx.actorId]);
  await audit(tx, 'procurement.supplier.bank.verify', 'procurement.supplier', supplierId, { bankId });
  await emit(tx, 'Supplier', supplierId, 'SupplierBankChanged', { supplierId, bankId, change: 'VERIFIED' });
  return (await listBanks(tx, supplierId, access)).find((x) => x.id === bankId)!;
}
export async function retireBank(tx: Tx, supplierId: string, bankId: string, access: Access): Promise<BankView> {
  const r = await tx.query(`UPDATE procurement.supplier_bank SET status = 'RETIRED' WHERE id = $1 AND supplier_id = $2 AND status <> 'RETIRED' RETURNING id`, [
    bankId,
    supplierId,
  ]);
  if (!r.rowCount) throw notFound('bank account');
  await audit(tx, 'procurement.supplier.bank.retire', 'procurement.supplier', supplierId, { bankId });
  await emit(tx, 'Supplier', supplierId, 'SupplierBankChanged', { supplierId, bankId, change: 'RETIRED' });
  return (await listBanks(tx, supplierId, access)).find((x) => x.id === bankId)!;
}
