import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { ean13Svg, isValidEan13, parseLabelRequest } from '../domain/catalogue.ts';
import { businessToday } from './common.ts';

// UC-059 label data: what to print per copy (product, price, barcode symbol). Layout (A4 sheet / label printer) is done by the screen; server PDF is PENDING (M04-OD-09).

export interface LabelView {
  skuId: string;
  code: string;
  name: string;
  localName: string | null;
  packSize: string | null;
  packUnit: string | null;
  mrp: string | null;
  sellingPrice: string | null;
  barcode: string;
  barcodeSvg: string | null;
  copies: number;
}
export async function buildLabels(tx: Tx, itemsParam: string): Promise<{ labels: LabelView[]; totalCopies: number }> {
  const items = parseLabelRequest(itemsParam);
  const today = await businessToday(tx);
  const labels: LabelView[] = [];
  const missing: string[] = [];
  for (const it of items) {
    const r = await tx.query(
      `SELECT s.id, s.code, s.name, s.local_name, s.pack_size::text AS pack_size, pu.code AS pack_unit, p.mrp::text AS mrp, p.selling_price::text AS selling,
              (SELECT barcode FROM catalogue.sku_barcode b WHERE b.tenant_id = s.tenant_id AND b.sku_id = s.id ORDER BY is_primary DESC, created_at LIMIT 1) AS barcode
         FROM catalogue.sku s LEFT JOIN catalogue.uom pu ON pu.tenant_id = s.tenant_id AND pu.id = s.pack_uom_id
         LEFT JOIN LATERAL (SELECT mrp, selling_price FROM catalogue.sku_price x WHERE x.tenant_id = s.tenant_id AND x.sku_id = s.id AND x.effective_from <= $2::date ORDER BY effective_from DESC, created_at DESC LIMIT 1) p ON true
        WHERE s.id = $1`,
      [it.skuId, today],
    );
    const x = r.rows[0];
    if (!x) throw new DomainError('NOT_FOUND', `product ${it.skuId} not found`);
    if (!x.barcode) {
      missing.push(x.code);
      continue;
    }
    labels.push({
      skuId: x.id,
      code: x.code,
      name: x.name,
      localName: x.local_name,
      packSize: x.pack_size,
      packUnit: x.pack_unit,
      mrp: x.mrp,
      sellingPrice: x.selling,
      barcode: x.barcode,
      barcodeSvg: isValidEan13(x.barcode) ? ean13Svg(x.barcode) : null,
      copies: it.copies,
    });
  }
  if (missing.length)
    throw new DomainError('VALIDATION_FAILED', `no barcode yet for: ${missing.join(', ')}; generate one first`, {
      errors: [{ field: 'items', message: `no barcode for ${missing.join(', ')}` }],
    });
  return { labels, totalCopies: labels.reduce((a, l) => a + l.copies, 0) };
}
