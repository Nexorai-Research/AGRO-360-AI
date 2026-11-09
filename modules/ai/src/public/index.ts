// Public surface of M15 AI & Intelligence (#ai). A consumer module: it imports no other module and the core never calls it.
export { forecastDemand, seasonalIndices, nextMonth } from '../domain/forecast.ts';
export type { MonthPoint, Forecast, ForecastMonth } from '../domain/forecast.ts';
export { scoreAnomalies } from '../domain/anomaly.ts';
export type { Scored } from '../domain/anomaly.ts';
export { suggestWith } from '../domain/basket.ts';
export type { Suggestion } from '../domain/basket.ts';
export { scoreCredit } from '../domain/risk.ts';
export type { PaymentFacts, RiskScore } from '../domain/risk.ts';
