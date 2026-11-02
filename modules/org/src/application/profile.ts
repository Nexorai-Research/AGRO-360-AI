import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { COMPANY_FIELDS, parseCompany } from '../domain/org.ts';
import type { CompanyInput } from '../domain/org.ts';
import { audit, emit, staleVersion } from './common.ts';

// UC-036 Franchise company profile. One row per franchise; every change appends a snapshot so documents can print the profile that was valid on their date
// ("a GSTIN change mid-year applies to new documents only").

export interface CompanyProfile {
  legalName: string;
  tradeName: string | null;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  address: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  logoRef: string | null;
  bankName: string | null;
  bankAccountHolder: string | null;
  bankAccountNumber: string | null;
  bankIfsc: string | null;
  signatoryName: string | null;
  signatoryDesignation: string | null;
  version: number;
  updatedAt: string;
}

const COLS: Record<(typeof COMPANY_FIELDS)[number], string> = {
  legalName: 'legal_name',
  tradeName: 'trade_name',
  gstin: 'gstin',
  pan: 'pan',
  stateCode: 'state_code',
  address: 'address',
  contactPhone: 'contact_phone',
  contactEmail: 'contact_email',
  bankName: 'bank_name',
  bankAccountHolder: 'bank_account_holder',
  bankAccountNumber: 'bank_account_number',
  bankIfsc: 'bank_ifsc',
  signatoryName: 'signatory_name',
  signatoryDesignation: 'signatory_designation',
};
const SELECT = `SELECT legal_name, trade_name, gstin, pan, state_code, address, contact_phone, contact_email, logo_ref, bank_name, bank_account_holder,
  bank_account_number, bank_ifsc, signatory_name, signatory_designation, version, updated_at FROM org.franchise_profile`;

function view(r: Record<string, unknown>): CompanyProfile {
  return {
    legalName: r.legal_name as string,
    tradeName: r.trade_name as string | null,
    gstin: r.gstin as string | null,
    pan: r.pan as string | null,
    stateCode: r.state_code as string | null,
    address: r.address as string | null,
    contactPhone: r.contact_phone as string | null,
    contactEmail: r.contact_email as string | null,
    logoRef: r.logo_ref as string | null,
    bankName: r.bank_name as string | null,
    bankAccountHolder: r.bank_account_holder as string | null,
    bankAccountNumber: r.bank_account_number as string | null,
    bankIfsc: r.bank_ifsc as string | null,
    signatoryName: r.signatory_name as string | null,
    signatoryDesignation: r.signatory_designation as string | null,
    version: r.version as number,
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

export async function getCompanyProfile(tx: Tx): Promise<CompanyProfile> {
  const r = await tx.query(`${SELECT} WHERE tenant_id = shared.current_tenant()`);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'company profile is not set up yet (franchise setup incomplete)');
  return view(r.rows[0]);
}

/** The profile that was in force at `at` (a timestamp) - what a document finalised then should print. */
export async function getCompanyProfileAsOf(tx: Tx, at: string): Promise<Record<string, unknown>> {
  const r = await tx.query<{ snapshot: Record<string, unknown> }>(
    `SELECT snapshot FROM org.franchise_profile_history WHERE effective_from <= $1::timestamptz ORDER BY version DESC LIMIT 1`,
    [at],
  );
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'no company profile was in force at that time');
  return r.rows[0].snapshot;
}

export async function updateCompanyProfile(tx: Tx, body: unknown, expectedVersion: number): Promise<{ profile: CompanyProfile; warnings: string[] }> {
  const patch: CompanyInput = parseCompany(body);
  const cur = await tx.query(`${SELECT} WHERE tenant_id = shared.current_tenant() FOR UPDATE`);
  if (!cur.rows[0]) throw new DomainError('NOT_FOUND', 'company profile is not set up yet (franchise setup incomplete)');
  const before = view(cur.rows[0]);
  if (before.version !== expectedVersion) throw staleVersion(before.version);

  // The identity checks must hold for the MERGED record, not only for the fields sent.
  const merged = { ...before, ...patch } as CompanyProfile;
  const errs: { field: string; message: string }[] = [];
  if (merged.gstin && merged.pan && merged.gstin.slice(2, 12) !== merged.pan)
    errs.push({ field: 'gstin', message: 'does not match the PAN (characters 3-12 of a GSTIN are the PAN)' });
  if (merged.gstin && merged.stateCode && merged.gstin.slice(0, 2) !== merged.stateCode)
    errs.push({ field: 'gstin', message: 'does not match the state code' });
  if (errs.length) throw new DomainError('VALIDATION_FAILED', errs.map((e) => `${e.field}: ${e.message}`).join('; '), { errors: errs });

  const sets: string[] = [];
  const vals: unknown[] = [];
  const changed: string[] = [];
  for (const f of COMPANY_FIELDS) {
    const v = patch[f];
    if (v === undefined || v === before[f]) continue;
    vals.push(v);
    sets.push(`${COLS[f]} = $${vals.length}`);
    changed.push(f);
  }
  if (changed.length === 0) return { profile: before, warnings: [] };
  vals.push(tx.ctx.actorId);
  const upd = await tx.query(
    `UPDATE org.franchise_profile SET ${sets.join(', ')}, version = version + 1, updated_by = $${vals.length}, updated_at = now()
      WHERE tenant_id = shared.current_tenant() RETURNING ${Object.values(COLS).join(', ')}, logo_ref, version, updated_at`,
    vals,
  );
  const after = view(upd.rows[0]!);
  await tx.query(`INSERT INTO org.franchise_profile_history (tenant_id, version, snapshot, changed_by) VALUES (shared.current_tenant(), $1, $2::jsonb, $3)`, [
    after.version,
    JSON.stringify(after),
    tx.ctx.actorId,
  ]);
  // Audit lists WHICH fields changed, never the values (bank account, GSTIN, PAN are statutory/financial identifiers).
  await audit(tx, 'org.company.update', 'org.franchise_profile', tx.ctx.tenantId, { fields: changed, version: after.version });
  await emit(
    tx,
    'org.franchise_profile',
    tx.ctx.tenantId,
    'CompanyProfileChanged',
    { tenantId: tx.ctx.tenantId, version: after.version, fields: changed },
    after.version,
  );
  const warnings = changed.includes('gstin') ? ['GSTIN_CHANGE_APPLIES_TO_NEW_DOCUMENTS_ONLY'] : [];
  return { profile: after, warnings };
}
