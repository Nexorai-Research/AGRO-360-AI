// Public surface of M15 AI & Intelligence (#ai). A consumer module: it imports no other module (module-dag M15) and the core never calls it (ADR 0018).
// Slice 1 is pure engines: the risk scheme, the typed tool registry, the approval token and the baseline forecast. The API layer wires domain ports into them.
export { TIERS, tierOfLevel, tierRule } from '../domain/risk.ts';
export type { RiskTier, AutonomyLevel, TierRule } from '../domain/risk.ts';
export { ToolRegistry, validateArgs, validateDefinition } from '../domain/tools.ts';
export type { ToolDefinition, ToolField, ToolKind } from '../domain/tools.ts';
export { canonicalJson, payloadHash, issueApproval, verifyApproval, MAX_TTL_MS } from '../domain/approval.ts';
export type { ApprovalClaims, Expected } from '../domain/approval.ts';
export { baselineForecast, wape } from '../domain/forecast.ts';
export type { Forecast, ForecastInput, ForecastState } from '../domain/forecast.ts';
export { recommendReorder, addDays } from '../domain/reorder.ts';
export type { ReorderInput, ReorderResult, ReorderState } from '../domain/reorder.ts';
export * from '../application/recommendations.ts';
export { rollingBacktest, detectDrift, explainForecast } from '../domain/monitoring.ts';
export type { Accuracy, Drift, Explanation, Fold } from '../domain/monitoring.ts';
export { scanSupplierPrices, duplicateRefunds } from '../domain/anomaly.ts';
export type { PricePoint, PriceSignal, PriceScan, RefundRow } from '../domain/anomaly.ts';
export { creditRisk, collectionPriority, churnRisk } from '../domain/customers.ts';
export type { CustomerSignal, CreditRisk, CollectionItem, Churn, Engagement, Band, Factor } from '../domain/customers.ts';
export { assessExpiry } from '../domain/expiry.ts';
export type { BatchExposure, ExpiryRisk, ExpiryAction } from '../domain/expiry.ts';
export { seasonalPlan } from '../domain/seasonal.ts';
export type { SeasonalInput, SeasonalPlan } from '../domain/seasonal.ts';
export { suggestPrice } from '../domain/pricing.ts';
export type { PriceInput, PriceSuggestion, PriceReason } from '../domain/pricing.ts';
export { runScenario, parseChanges, SCENARIO_VARIABLES } from '../domain/scenario.ts';
export type { ScenarioChanges, ScenarioResult, Outcome } from '../domain/scenario.ts';
export { scoreDataQuality } from '../domain/quality.ts';
export type { QualityInput, QualityScore, QualityIssue } from '../domain/quality.ts';
export { planReport, parsePeriod, REPORTS } from '../domain/nlreport.ts';
export type { ReportPlan, ReportDef, Period, PlanState } from '../domain/nlreport.ts';
export { compareMethods } from '../domain/champion.ts';
export type { Comparison, MethodScore } from '../domain/champion.ts';
export { assessCashFlow } from '../domain/cashflow.ts';
export type { CashInput, CashRisk, CashHorizon } from '../domain/cashflow.ts';
export { crossBranch } from '../domain/crossbranch.ts';
export type { BranchRow, BranchView, TransferSuggestion, CrossBranch } from '../domain/crossbranch.ts';
export { buildDigest, mergeDigests, weeklyInsights } from '../domain/digest.ts';
export type { Digest, Exception, ExceptionKind, Severity, StockScanItem, DigestInput, Weekly, WeeklyInput } from '../domain/digest.ts';
export { seasonalAnomaly, draftReport } from '../domain/narrative.ts';
export type { SeasonalAnomaly, ReportFacts, Draft } from '../domain/narrative.ts';
export * from '../application/governance.ts';
export * from '../application/risk-cases.ts';
export * from '../application/modelops.ts';
export * from '../application/jobs.ts';
export { AI_EVENTS } from '../application/events.ts';
export type { AiEvent } from '../application/events.ts';
export { unusualDiscounts, afterHours, refundPatterns, stockAdjustmentPatterns, creditExtension, istDay } from '../domain/transactions.ts';
export type { TxFinding, InvoiceRow, RefundRow as TxRefundRow, AdjustmentRow, CreditCustomer } from '../domain/transactions.ts';
export * from '../application/feeds2.ts';
export { bestWeekday, pickChannel, followUpState, WEEKDAYS, MIN_RECEIPTS } from '../domain/collection-plan.ts';
export type { BestDay, ChannelAdvice, ConsentState } from '../domain/collection-plan.ts';
export { checkRate, flaggedLines, supplierView, MIN_HISTORY as PRICE_MIN_HISTORY } from '../domain/price-check.ts';
export type { LineRate, RateCheck, LineFinding, SupplierRow, SupplierView } from '../domain/price-check.ts';
export { seasonIndex, payrollOutflow, gstOutflow, assessCashFlowPlus, bankCrossCheck, daysBetween } from '../domain/cash-plus.ts';
export type { SeasonIndex, Outflow, CashPlus, BankCrossCheck, BankFlag, BankAccountFacts, PayrollFacts, GstFacts } from '../domain/cash-plus.ts';
export { fundBudget, parseBudgetInputs, BUDGET_VARIABLES } from '../domain/budget.ts';
export type { BudgetInputs, BudgetCandidate, BudgetLine, BudgetResult } from '../domain/budget.ts';
export * from '../domain/forecast-lab.ts';
export * from '../domain/village.ts';
export * from '../domain/repeat.ts';
export * from '../domain/planning.ts';
export * from '../domain/quality-more.ts';
export * from '../application/forecast-ops.ts';
export * from '../domain/reports.ts';
export * from '../domain/strategy.ts';
export * from '../application/reports.ts';
export * from '../domain/weather.ts';
export * from '../application/weather.ts';
export {
  ACTIONS,
  POLICY_ACTION_NAMES,
  RECOMMENDATION_KINDS,
  KIND_REORDER,
  KIND_PRICE,
  KIND_DISCOUNT,
  KIND_TRANSFER,
  KIND_RETURN,
  KIND_VOUCHER,
  KIND_MESSAGE,
  ACTION_RETURN,
  ACTION_VOUCHER,
  ACTION_MESSAGE,
  VOUCHER_T3_AMOUNT,
  MESSAGE_T3_AUDIENCE,
  ACTION_PRICE,
  ACTION_DISCOUNT,
  ACTION_TRANSFER,
  PRICE_T3_PCT,
  DISCOUNT_T3_PCT,
  actionOfKind,
  actionByName,
  needsSecondApprover,
  mayApprove,
} from '../domain/actions.ts';
export type {
  ActionDef,
  ActionTier,
  PriceRevisionPayload,
  DiscountPayload,
  TransferPayload,
  ReturnPayload,
  VoucherPayload,
  MessagePayload,
  SecondApproverRule,
} from '../domain/actions.ts';
export { shelfLifeCap, chooseSupplier, fitBudget, transferCost, pickTransferTarget } from '../domain/basket.ts';
export type {
  ShelfLifeInput,
  ShelfLifeResult,
  SupplierOption,
  SupplierChoice,
  BasketLine,
  FundedLine,
  FundStatus,
  Basket,
  TransferCost,
  BranchCapacity,
  TransferTarget,
} from '../domain/basket.ts';
export * from '../application/actions.ts';
export * from '../application/approval-rules.ts';
export * from '../domain/voice.ts';
export * from '../domain/village-trend.ts';
export * from '../domain/crop-map.ts';
export * from '../domain/expansion.ts';
export * from '../application/crop-factors.ts';

export * from '../domain/agro.ts';
export * from '../application/agro.ts';
export * from '../domain/agro-import.ts';
export * from '../application/agro-import.ts';
export * from '../domain/ocr.ts';
export * from '../application/ocr.ts';
export * from '../domain/training.ts';
export * from '../domain/shelf.ts';
export * from '../application/training.ts';
export * from '../application/shelf.ts';
export * from '../domain/search.ts';
export * from '../application/search.ts';
export * from '../domain/marketing.ts';
// Prompt 13: unified assistant domain (pure). Intent routing, injection and tool guards, answer validation, languages, context window, provider and usage controls.
export { classifyIntent, routeIntent } from '../domain/assistant-intent.ts';
export type { Intent, IntentResult, RouteDecision } from '../domain/assistant-intent.ts';
export {
  detectInjection,
  wrapUntrusted,
  redactSecrets,
  minimizeToolResult,
  ToolBudget,
  assistantToolPolicy,
  assertGetPathAllowed,
} from '../domain/assistant-guard.ts';
export type { AssistantToolPolicy } from '../domain/assistant-guard.ts';
export { validateAnswer, sanitizeFragment, FragmentStreamer, labelClaim, provenanceLine } from '../domain/assistant-response.ts';
export type { Issue as AnswerIssue, ClaimKind } from '../domain/assistant-response.ts';
export {
  APPROVED_LANGUAGES,
  isLang as isAssistantLang,
  detectLanguage,
  resolveLanguage,
  formatInr,
  formatDate,
  preserveIdentifiers,
  languageInstruction,
  fallbackMessage,
} from '../domain/assistant-language.ts';
export type { Lang as AssistantLang, FallbackKind } from '../domain/assistant-language.ts';
export { buildWindow, summariseOlder, admitMemory, isStale } from '../domain/assistant-memory.ts';
export type { MemoryRecord, MemoryContext } from '../domain/assistant-memory.ts';
export {
  normalizeProviderError,
  parseProviderResponse,
  retryDelayMs,
  mayRetry,
  MAX_RETRIES,
  CircuitBreaker,
  selectModel,
} from '../domain/assistant-provider.ts';
export type { LlmProvider, LlmRequest, LlmResponse, ProviderErrorCategory } from '../domain/assistant-provider.ts';
export { costOf, estimateTokens, assertRequestSize, UsageMeter } from '../domain/assistant-usage.ts';
export * from '../application/assistant-conversations.ts';
// Prompt 13: assistant proposals (server-side approval record) and preferences memory.
export * from '../domain/assistant-proposal.ts';
export * from '../application/assistant-proposals.ts';
export {
  getAssistantPreferences,
  listMemory,
  setMemory,
  forgetMemory,
  forgetAllMemory,
  MEMORY_VALUES,
  MEMORY_KEYS,
} from '../application/assistant-memory-store.ts';
export type { MemoryItem, MemoryKey, AssistantPreferences } from '../application/assistant-memory-store.ts';
export { argsGroundedInPersonText } from '../domain/assistant-provenance.ts';
export { datamark, undatamark } from '../domain/assistant-datamark.ts';
