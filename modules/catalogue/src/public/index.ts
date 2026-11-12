// Public surface of M04 Product Catalogue & Pricing (#catalogue). Other modules may import ONLY from here.
export * from '../application/categories.ts';
export * from '../application/masters.ts';
export * from '../application/products.ts';
export * from '../application/parts.ts';
export * from '../application/pricing.ts';
export * from '../application/import-export.ts';
export * from '../application/labels.ts';
export { catalogueProvisioner, seedUoms } from '../application/provision.ts';
export type { Access, CatalogueDeps, SkuActivityProbe, SkuLimitGate } from '../application/common.ts';
export { NO_EXTRA_ACCESS } from '../application/common.ts';
export {
  computeExpiry,
  ean13Svg,
  ean13Modules,
  ean13CheckDigit,
  isValidEan13,
  internalEan13,
  applyAdjustment,
  parsePriceChange,
  parseTaxMapping,
  quantityFitsPrecision,
  REGULATED_TYPES,
  IMPORT_COLUMNS,
  DEFAULT_CATEGORIES,
  DEFAULT_UOMS,
} from '../domain/catalogue.ts';
export type { RegulatedType } from '../domain/catalogue.ts';
export * from '../application/agri-pricing.ts';
export * from '../application/product-rules.ts';
export { priceQualityCounts } from '../application/ai-quality.ts';
export type { PriceQualityCounts } from '../application/ai-quality.ts';
export * from '../application/ai-drafts.ts';

export { skusWithIngredients } from '../application/ai-agro.ts';
export type { AgroSkuFact } from '../application/ai-agro.ts';
export * from '../application/ai-search.ts';
