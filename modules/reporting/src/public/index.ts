// Public surface of M13 Reports & Analytics (#reporting). A consumer module: it imports no other module (module-dag M13) and the core never calls it.
// Data reaches it through the API layer, which reads other modules' public ports and passes plain values in.
export { METRICS, metricById, visibleMetrics } from '../domain/metrics.ts';
export type { MetricDefinition } from '../domain/metrics.ts';
export { toCsv, csvCell, MAX_EXPORT_ROWS, MAX_EXPORT_COLUMNS } from '../domain/export.ts';
export type { ExportColumn, ExportFormat, Cell } from '../domain/export.ts';
export { DEFAULT_SEASONS, validateSeasons, seasonOf, compareSeason, monthsOf } from '../domain/seasons.ts';
export type { Season, SaleRow, SeasonalComparison } from '../domain/seasons.ts';
export { DATASETS, OPERATORS, validateView } from '../domain/views.ts';
export type { ViewDefinition, DatasetDef } from '../domain/views.ts';
export { makeTile, allowedTiles } from '../domain/tiles.ts';
export type { Tile, TileInput, TileState } from '../domain/tiles.ts';
