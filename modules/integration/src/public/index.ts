// Public surface of M16 Integration, Portals & Platform Reliability (#integration). A consumer module: it imports no other module (module-dag M16) and the core never calls it (ADR 0019).
// Other modules' data reaches it only through functions the API layer passes in (ports), and it writes only to schema `integration` (and cleans shared.idempotency_record).
export * from '../application/jobs.ts';
export * from '../application/apikeys.ts';
export * from '../application/webhooks.ts';
export * from '../application/health.ts';
export * from '../application/integrity.ts';
export * from '../application/backup.ts';
export * from '../application/retention.ts';
export { JOB_DEFS, decideRun, jobDef, STALE_RUN_MINUTES } from '../domain/jobs.ts';
export type { JobDef, RunDecision, SkipReason, TenantStatus } from '../domain/jobs.ts';
export { SCOPES, SCOPE_TITLES, checkKey, hashKey, ipAllowed, isScope, makeKey, parseKey, validAllowEntry } from '../domain/apikey.ts';
export { PUBLIC_ROUTES, buildOpenApi } from '../domain/openapi.ts';
export type { Scope } from '../domain/apikey.ts';
export {
  BACKOFF_SECONDS,
  DISABLE_AFTER_HOURS,
  MAX_ATTEMPTS,
  PUBLIC_EVENTS,
  aliasOf,
  checkUrl,
  deriveSecret,
  matchesEvent,
  nextDelaySeconds,
  redact,
  sign,
  validPattern,
  verifySignature,
} from '../domain/webhook.ts';
export { SERVICES, DEFAULT_OBJECTIVE, evaluate, percentile } from '../domain/slo.ts';
export type { Service, SloStatus, Sample } from '../domain/slo.ts';
export {
  BACKUP_FORMAT,
  drift as backupDrift,
  drPassed,
  equalManifests,
  keyFor as backupKeyFor,
  open as openBackup,
  readCounts,
  seal as sealBackup,
  sha256,
} from '../domain/backup.ts';
export { CLASSES as RETENTION_CLASSES, DEFAULT_DAYS, FLOOR_DAYS, blockedBecause } from '../domain/retention.ts';
export * from '../application/sync.ts';
export { DEVICE_ID, OP_ID, classify, compareVersions, decodeCursor, encodeCursor, opProblem, tooOld, validVersion } from '../domain/sync.ts';
export type { ConflictPolicy, OpStatus } from '../domain/sync.ts';
export { checkRelease, makeGrant, makeManifest, permissionsHash, signingKeys, verifySignature as verifyEd25519 } from '../domain/signing.ts';
export type { GrantClaims, ReleaseManifest, SigningKeys } from '../domain/signing.ts';
export * from '../application/connectors.ts';
export * from '../application/payments.ts';
export * from '../application/feeds.ts';
export * from '../application/devices.ts';
export { MANIFESTS, manifestOf, sandboxProvider } from '../domain/manifests.ts';
export { ProviderError, certify, executeWithPolicy, providerRefFor, manifestProblems, breakerMinutes, circuitOpen } from '../domain/connector.ts';
export type { ConnectorAdapter, Manifest, ProviderHarness, Scenario } from '../domain/connector.ts';
export { checkAmount, upiLink, matchLine as matchSettlement, refundAllowed, missingInProvider, canMove as canMovePayment } from '../domain/payments.ts';
export { matchLine as matchFeedLine, diffLine, parseFeed, touchesRegulated } from '../domain/feed.ts';
export type { FeedLine, KnownProduct } from '../domain/feed.ts';
export { checkReading, convert as convertUnit, isUnit, labelState } from '../domain/devices.ts';
export * from '../application/alerts.ts';
