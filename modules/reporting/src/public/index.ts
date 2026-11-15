// Public surface of M13 Reports & Analytics (#reporting). A consumer module: it imports no other module (module-dag M13) and the core never calls it.
// Slice 1 engines are pure; slice 2 adds the report queries, which read ONLY the reporting.ds_* views (migration 0031) - never another module's tables or code.
export { METRICS, metricById, visibleMetrics } from '../domain/metrics.ts';
export type { MetricDefinition } from '../domain/metrics.ts';
export { toCsv, csvCell, MAX_EXPORT_ROWS, MAX_EXPORT_COLUMNS } from '../domain/export.ts';
export type { ExportColumn, ExportFormat, Cell } from '../domain/export.ts';
export { toXlsx, XLSX_MIME } from '../domain/xlsx.ts';
export { toPdf, PDF_MIME, MAX_PDF_ROWS } from '../domain/pdf.ts';
export { DEFAULT_SEASONS, validateSeasons, seasonOf, compareSeason, monthsOf } from '../domain/seasons.ts';
export type { Season, SaleRow, SeasonalComparison } from '../domain/seasons.ts';
export { DATASETS, OPERATORS, validateView } from '../domain/views.ts';
export type { ViewDefinition, DatasetDef } from '../domain/views.ts';
export { makeTile, allowedTiles } from '../domain/tiles.ts';
export type { Tile, TileInput, TileState } from '../domain/tiles.ts';
export {
  PROJECTION_VERSION,
  POLICIES,
  classifyFreshness,
  elementOf,
  absentElement,
  completenessOf,
  resolveEntity,
  isUuid,
  boundedLimit,
  limitRows,
  cacheKey,
  toAiView,
  MAX_LIST,
  PROJECTED_KINDS,
  isProjected,
  MAX_PROJECTION_FAILURES,
  MIN_REFRESH_SECONDS,
  refreshAfterSeconds,
  refreshDecision,
  afterFailure,
  elementFromProjection,
} from '../domain/context.ts';
export type {
  ContextKind,
  ContextElement,
  ValueKind,
  Classification,
  FreshnessClass,
  FreshnessPolicy,
  ElementStatus,
  Provenance,
  Completeness,
  Candidate,
  Resolution,
  AiView,
  ProjectionRow,
  ProjectionStatus,
} from '../domain/context.ts';
export * from '../application/common.ts';
export * from '../application/sales.ts';
export * from '../application/stock.ts';
export * from '../application/finance.ts';
export * from '../application/dashboards.ts';
export * from '../application/seasons.ts';
export { ensureSalesSummary } from '../application/summary.ts';
export * from '../application/views.ts';
export * from '../application/ai-feeds.ts';
export * from '../application/ai-cash.ts';
export * from '../application/ai-cash-plus.ts';
export * from '../application/ai-village.ts';
