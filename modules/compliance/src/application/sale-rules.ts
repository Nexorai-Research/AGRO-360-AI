import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { assertSkusSellable, taxFor } from '#catalogue';
import type { ProductTax, SellRules } from '#catalogue';
import { assertLicenceAllowsSale } from '#org';
import type { TaxKind } from '../domain/tax.ts';
import { assertNoRestrictedIngredient } from './restricted.ts';
import { assertRegistrationsValid } from './registrations.ts';
import { enforce } from './evaluate.ts';

// M11 ComplianceService, the part a sale needs now: the tax of each product on the document date (UC-118) and the regulatory checks before anything is consumed (UC-129 / UC-207).
// The rules are DATA owned elsewhere (product flags in M04 / UC-063, licences in M03 / UC-037); this module applies them and never invents one.

export interface SaleLineTax {
  skuId: string;
  code: string;
  hsnCode: string | null;
  taxCode: string;
  kind: TaxKind;
  ratePct: string;
}

/**
 * The GST of every product on the document date. A product with no HSN code and no tax category refuses the whole sale and names the products (HSN_MISSING): a tax invoice cannot
 * guess a rate. An unknown tax kind is refused too, so a new kind added in M03 cannot slip through as taxable.
 */
export async function taxForSkus(tx: Tx, skuIds: readonly string[], onDate: string): Promise<Map<string, SaleLineTax>> {
  const out = new Map<string, SaleLineTax>();
  const missing: string[] = [];
  const codes = new Map(
    (await tx.query<{ id: string; code: string }>(`SELECT id::text, code FROM catalogue.sku WHERE id = ANY($1::uuid[])`, [[...new Set(skuIds)]])).rows.map(
      (r) => [r.id, r.code],
    ),
  );
  for (const skuId of new Set(skuIds)) {
    let t: ProductTax;
    try {
      t = await taxFor(tx, skuId, onDate);
    } catch (e) {
      if (e instanceof DomainError && e.code === 'HSN_MISSING') {
        missing.push(codes.get(skuId) ?? skuId);
        continue;
      }
      throw e;
    }
    if (!['GST', 'EXEMPT', 'NIL', 'NON_GST'].includes(t.kind))
      throw new DomainError('TAX_KIND_UNKNOWN', `tax category ${t.taxCode} has an unsupported kind ${t.kind}`);
    out.set(skuId, { skuId, code: codes.get(skuId) ?? skuId, hsnCode: t.hsnCode, taxCode: t.taxCode, kind: t.kind as TaxKind, ratePct: t.ratePct });
  }
  if (missing.length) throw new DomainError('HSN_MISSING', `no HSN code or tax category on the invoice date for: ${missing.join(', ')}`, { products: missing });
  return out;
}

export interface SaleLineFacts {
  skuId: string;
  /** Quantity in the BASE unit. */
  qty: string;
  crop?: string | undefined;
  targetPest?: string | undefined;
  dose?: string | undefined;
}
export interface SaleCheck {
  branchId: string;
  onDate: string;
  lines: readonly SaleLineFacts[];
  farmerRef?: string | undefined;
  /** The registered customer, if any: per-customer quantity caps need one. */
  customerId?: string | undefined;
  /** Quantity of a product already sold to this customer on the date (invoices not cancelled). Supplied by M07, which owns the invoices. */
  soldToday(skuId: string): Promise<string>;
  /** May the caller override an expired-licence block (FA only, policy `licence.allow_override`), with the reason they gave. */
  licenceOverride?: { canOverride: boolean; reason: string } | undefined;
}

/**
 * UC-129 / UC-207, before stock moves: every product sellable (active, not blocked, not banned - M04), a valid branch licence for each regulated category (M03), the farmer's identity
 * reference when a product needs it, crop / target pest / dose for products that need a recommendation, and the per-customer daily quantity cap.
 */
export async function assertSaleCompliance(tx: Tx, c: SaleCheck): Promise<Map<string, SellRules>> {
  const rules = await assertSkusSellable(
    tx,
    c.lines.map((l) => l.skuId),
  );
  for (const type of new Set([...rules.values()].map((r) => r.regulatedType).filter((t) => t !== 'NONE')))
    await assertLicenceAllowsSale(tx, { branchId: c.branchId, categoryCode: type, onDate: c.onDate }, c.licenceOverride);
  const needFarmer = [...rules.values()].filter((r) => r.requiresFarmerId);
  if (needFarmer.length && !c.farmerRef?.trim()) {
    const codes = needFarmer.map((r) => r.code);
    throw new DomainError('VALIDATION_FAILED', `farmerRef: the farmer's identity reference is required for ${codes.join(', ')}`, {
      errors: [{ field: 'farmerRef', message: `required for ${codes.join(', ')}` }],
    });
  }
  const errors: { field: string; message: string }[] = [];
  for (const [i, l] of c.lines.entries()) {
    const r = rules.get(l.skuId)!;
    if (r.requiresRecommendation)
      for (const [k, label] of [
        ['crop', 'crop'],
        ['targetPest', 'target pest'],
        ['dose', 'recommended dose'],
      ] as const)
        if (!l[k]?.trim()) errors.push({ field: `lines[${i}].${k}`, message: `${label} is required for ${r.code}` });
  }
  if (errors.length) throw new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
  // per-customer daily cap (base unit): the cap is per product, so lines of the same product add up
  const perSku = new Map<string, bigint>();
  for (const l of c.lines) perSku.set(l.skuId, (perSku.get(l.skuId) ?? 0n) + toMicro(l.qty));
  for (const [skuId, qty] of perSku) {
    const cap = rules.get(skuId)!.maxQtyPerCustomerDay;
    if (cap === null) continue;
    if (!c.customerId)
      throw new DomainError('CUSTOMER_REQUIRED', `${rules.get(skuId)!.code} has a daily quantity cap per customer; the sale needs a registered customer`, {
        skuId,
      });
    const sold = toMicro(await c.soldToday(skuId));
    if (sold + qty > toMicro(cap))
      throw new DomainError(
        'QUANTITY_CAP_EXCEEDED',
        `${rules.get(skuId)!.code}: the daily limit per customer is ${cap}; ${fromMicro(sold)} already sold today, ${fromMicro(qty)} requested`,
        { skuId, cap, soldToday: fromMicro(sold), requested: fromMicro(qty) },
      );
  }
  // M11 data-driven checks (UC-211 restricted ingredients, UC-316 product registration, UC-329/330 approved rules): a banned or restricted ingredient and a lapsed registration refuse the sale;
  // every regulated line is evaluated against the rules in force and the decision is stored (an override reuses the licence-override permission and reason).
  const skuIds = [...rules.keys()];
  await assertNoRestrictedIngredient(tx, skuIds, c.onDate);
  await assertRegistrationsValid(tx, skuIds, c.onDate);
  for (const l of c.lines) {
    const r = rules.get(l.skuId)!;
    if (r.regulatedType === 'NONE') continue;
    await enforce(tx, {
      subject: 'SALE',
      onDate: c.onDate,
      branchId: c.branchId,
      skuId: l.skuId,
      customerId: c.customerId ?? null,
      qty: l.qty,
      regulatedType: r.regulatedType,
      farmerRef: c.farmerRef ?? null,
      override: c.licenceOverride,
    });
  }
  return rules;
}

// quantities have at most 6 decimals (numeric(18,6)); BigInt micro-units keep the comparison exact
function toMicro(s: string): bigint {
  const [i = '0', f = ''] = s.split('.');
  return BigInt(i + f.padEnd(6, '0').slice(0, 6));
}
function fromMicro(v: bigint): string {
  const s = v.toString().padStart(7, '0');
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/0+$/, '').replace(/\.$/, '');
}
