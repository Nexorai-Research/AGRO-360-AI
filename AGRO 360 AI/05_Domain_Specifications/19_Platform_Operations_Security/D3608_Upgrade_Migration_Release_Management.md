# D3608 — Upgrade, Migration & Release Management

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored process. Cadence and tooling are proposals. Not approved. |
| Owner / reviewers | Release manager / engineering lead (owner); DevOps lead, QA lead, Support lead, Product owner |
| Sources | Doc 19; D3601, D3603, D3702, D3708; Blueprint V1.0 §13 |
| Depends on | D3601; D3603; CI/CD |
| Required before | Release engineering (R0 pipeline; production releases R3) |

## 1. Release model
Trunk-based development, short-lived branches, feature flags for incomplete work, immutable build artefacts per commit, promotion through environments with the same artefact. Versioning: semantic versions for the platform and APIs; build metadata with commit SHA; database schema versions tracked in a migration ledger; client–server compatibility matrix.

## 2. Release types and cadence (proposal)
| Type | Cadence | Process |
|---|---|---|
| Regular | Weekly/bi-weekly | Full pipeline; feature flags; staged rollout |
| Hotfix | As needed | Fast path with reduced scope, mandatory tests for touched areas, post-release review |
| Major | Quarterly or per milestone | Release candidate, extended testing, customer communication, migration rehearsal |
| Emergency security | Immediate | Security-led, accelerated approvals, post-incident review |

## 3. Pipeline gates
Build → tests (D3702) → security scans → migration dry-run on production-like data → staging deploy → smoke/E2E → performance regression check → approvals (release manager + product owner; security for risky changes) → production rollout (canary/rolling) → post-deploy verification → release notes (D3708).

## 4. Database migrations
Expand → migrate → contract: additive changes first, application tolerates both schemas, data backfill in controlled batches (resumable, idempotent), contract step in a later release after verification. Rules: no destructive change without backup/PITR marker and approval; long-running operations avoid table locks (online index builds, batched updates); migrations tested on a copy with realistic volume; every migration documents rollback or forward-fix; ledger/immutable tables changed only by approved procedures; RLS policies re-verified after migration by introspection tests.

## 5. Rollout strategies
Rolling or blue/green with health checks; canary by percentage or by selected tenants (internal/pilot tenants first); feature flags per tenant/plan/branch; kill switches; automatic rollback on health failure or SLO burn; data rollback is not assumed — forward-fix preferred, with PITR for disasters.

## 6. Customer upgrade management
SaaS tenants are upgraded centrally; notifications for notable changes; maintenance windows outside business hours; opt-in beta channels; silo or edge components follow a compatible-version policy: server supports N−1 edge versions; forced upgrade when a security fix requires it; edge updates are signed, staged and reversible (D3202). Deprecation policy: announced with minimum notice (D3708), compatibility shims, usage telemetry to decide removal.

## 7. Compatibility
API versions supported concurrently per policy; event schema versions published in parallel during deprecation; mobile/edge minimum-version enforcement; offline command compatibility across schema versions (journal replay after upgrade); data format compatibility for exports/imports.

## 8. Change control
Change record for each release: scope, risk, test evidence, rollback plan, approvers; CAB-lite review for high-risk changes (ledger, tenancy, auth, migrations); emergency changes documented retroactively within 24 h; freeze periods (e.g., month-end, peak seasons) configurable by owner.

## 9. Environments and configuration
Configuration as code; environment parity checks; secrets rotation processes; infrastructure changes through IaC reviews; drift detection.

## 10. Metrics
Deployment frequency, lead time, change failure rate, mean time to restore, rollback rate, migration duration, percentage of releases with customer-impacting incidents.

## 11. Tests
Migration up/down/forward on populated data; mixed-version compatibility (old app with new schema and vice versa); rollback drill; feature-flag matrix; canary comparison; backward compatibility of APIs/events/journal replay.

## 12. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3608-OD-01 | Release cadence and freeze windows | Product + Engineering |
| D3608-OD-02 | Support window for older edge/mobile versions | Product + Support |
| D3608-OD-03 | Canary tenant selection | Product |
| D3608-OD-04 | Approval roles per release type | Engineering + Product |

## 13. Acceptance criteria
- AC-D3608-01: Production deploy and rollback rehearsed in staging.
- AC-D3608-02: Every migration has a documented, tested rollback/forward-fix.
- AC-D3608-03: Reviewer records decision.

## 14. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
