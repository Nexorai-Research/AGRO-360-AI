// Public surface of M01 Platform & Franchise Management. Other modules and the API may import ONLY from here (#platform).
// Ports provided to the rest of the system: TenantDirectory (tenant lifecycle state), EntitlementCheck (server-side licensing), ProvisionerRegistry
// (other modules register their day-one defaults here). M01 itself imports no other business module (DAG layer L0).

export { ProvisionerRegistry } from '../application/provisioning.ts';
export type { Provisioner, ProvisioningContext, Pools, ProvisioningOutcome, ProvisioningStatus } from '../application/provisioning.ts';

export { getCurrentTenantStatus, statusToErrorCode } from '../application/tenant-directory.ts';
export type { TenantStatusInfo } from '../application/tenant-directory.ts';

export { loadEntitlements, assertModuleEnabled, getLimit } from '../application/entitlement-check.ts';
export type { EffectiveEntitlements, SubscriptionInfo } from '../application/entitlement-check.ts';
export {
  evaluateEntitlements,
  parseEntitlementValue,
  ALL_KEYS,
  LIMIT_KEYS,
  MODULE_KEYS,
  TOGGLEABLE_MODULES,
  ALWAYS_ON_MODULES,
} from '../domain/entitlements.ts';
export type { ResolvedEntitlement, EntitlementValue, StoredEntitlement, StoredOverride } from '../domain/entitlements.ts';

export { createFranchise } from '../application/create-franchise.ts';
export { recordAdminCredentialsIssued } from '../application/admin-credentials.ts';
export {
  saveAdminLogin,
  adminLoginsFor,
  revealAdminPassword,
  markOwnerPasswordChanged,
  adminPasswordIssuedAt,
  setAdminLoginState,
} from '../application/admin-login.ts';
export type { AdminLoginView, Sealer } from '../application/admin-login.ts';
export { getFranchiseFeatures, setFranchiseFeatures } from '../application/franchise-features.ts';
export type { FranchiseFeatures } from '../application/franchise-features.ts';
export type { CreateResult, CreatedFranchise } from '../application/create-franchise.ts';
export { runProvisioning } from '../application/provisioning.ts';
export { listFranchises, getFranchise } from '../application/franchise-queries.ts';
export type { FranchiseList, FranchiseDetail, ListQuery } from '../application/franchise-queries.ts';
export { updateFranchise, suspendFranchise, reactivateFranchise, parseExpectedVersion } from '../application/franchise-commands.ts';
export type { UpdateResult, LifecycleResult } from '../application/franchise-commands.ts';
export { parseCreateFranchise, canTransition, codeBase, firstFreeCode, maskEmail, maskMobile, maskName } from '../domain/franchise.ts';
export type { CreateFranchiseInput, FranchiseStatus } from '../domain/franchise.ts';

export { listPlans, getPlan, createPlan, createVersion, updateDraftVersion, publishVersion, retireVersion, retirePlan } from '../application/plans.ts';
export type { PlanSummary, PlanVersionSummary } from '../application/plans.ts';
export { assignSubscription, parseAssignSubscription } from '../application/subscription.ts';
export type { AssignInput, AssignResult } from '../application/subscription.ts';

export { queryAudit } from '../application/audit-query.ts';
export type { AuditPage, AuditQuery } from '../application/audit-query.ts';

export { recordUsage, assertWithinLimit, recordUsageGauges } from '../application/usage.ts';
export type { UsageResult } from '../application/usage.ts';
export * from '../application/extras.ts';

// Application observability (usage, issues and journeys of the people using the application).
export {
  recordAppEvents,
  purgeAppEvents,
  observabilityDays,
  totals as observabilityTotals,
  bySurface as observabilityBySurface,
  daily as observabilityDaily,
  userUsage as observabilityUserUsage,
  topIssues as observabilityTopIssues,
  topPages as observabilityTopPages,
  franchiseUsage as observabilityFranchiseUsage,
  userJourney as observabilityUserJourney,
  listIssueStates as observabilityListIssueStates,
  saveIssueState as observabilitySaveIssueState,
  clearIssueState as observabilityClearIssueState,
} from '../application/observability.ts';
export type {
  Scope as ObservabilityScope,
  UserRow as ObservabilityUserRow,
  IssueRow as ObservabilityIssueRow,
  Totals as ObservabilityTotals,
  Visit as ObservabilityVisit,
  IssueState as ObservabilityIssueState,
} from '../application/observability.ts';
export {
  parseClientEvents,
  normaliseRoute,
  classifyRequest,
  userProfile,
  ADOPTION_LABEL,
  RETENTION_DAYS as OBSERVABILITY_RETENTION_DAYS,
  SLOW_MS,
} from '../domain/observability.ts';
export type { AppEventInput, UserUsage, Profile as ObservabilityProfile, Adoption, Surface } from '../domain/observability.ts';
