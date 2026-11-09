# D2601 — Phase 2.6 Acceptance Evidence Report

**Product:** Medhavya Systems AGRO 360 AI  
**Phase:** 2.6 Acceptance  
**Version:** 0.1 — Draft for owner/domain review  
**Status:** Draft specification / evidence template; not approved or implementation proof  
**Dependencies:** Phase 2.6 specification and implementation repository  
**Required before:** Before Phase 2.7

## 1. Purpose
Repository/commit; migrations; tenant isolation; identity/authz; audit; outbox; OpenAPI; CI and test evidence.

## 2. Context and governing constraints
Prove the existing Phase 2.6 foundation in the actual implementation repository. These records are evidence templates until repository inspection, automated tests and owner sign-off supply real values.

The following architecture invariants apply unless a formally approved ADR changes them:
- Tenant and organization scope must be explicit on every tenant-owned record and every read/write path.
- Authorization is default-deny; enforce permissions in application use cases, not only in the UI.
- Inventory is an append-only movement ledger; corrections use compensating movements, never destructive edits.
- Posted financial journals are immutable; corrections use approved reversals/adjustments with traceable source references.
- Use idempotency for retryable commands and transactional outbox + deduplicating consumers for integration events.
- Never use last-write-wins for stock, money, invoice numbering, or other consequential business state.
- AI is advisory by default; agents use scoped domain APIs/MCP tools, never unrestricted direct database access.
- Record actor, tenant, organization, timestamp, correlation/request ID, action, target and outcome for consequential actions.
- Keep provider-specific logic behind adapters; do not bind domain rules to a single cloud, payment, messaging or AI vendor.
- All unresolved policy, legal, tax, security and operational choices remain explicit decision records; do not silently invent them.

## 3. Scope
- Repository URL, branch and exact commit SHA
- Environment and dependency versions
- Commands executed and exit codes
- Test reports, migration results and CI run links
- Requirement-level evidence and reviewer identity

In scope:
- Define domain responsibilities, actors, permissions, inputs, outputs and lifecycle.
- Define tenant/organization ownership, data contracts, validation and audit requirements.
- Define API/event boundaries and integration behavior where relevant.
- Define failure handling, observability, security and operational support.
- Define testable acceptance criteria and evidence needed for approval.

Out of scope / not assumed:
- No claim that this capability is already implemented or deployed.
- No invented legal, tax, payment-provider, agronomic or jurisdictional rule.
- No implicit approval of open ADRs, product policies, thresholds or commercial assumptions.
- No direct database mutation by AI agents or external integrations outside approved domain APIs.

## 4. Functional and domain requirements
- **FR-D2601-01:** The system shall enforce tenant and organization scope for all reads, writes, exports and background jobs.
- **FR-D2601-02:** The system shall validate actor identity, permission, resource state and business preconditions before executing a command.
- **FR-D2601-03:** The system shall preserve source references, actor, timestamps, correlation identifiers and audit evidence for consequential changes.
- **FR-D2601-04:** The system shall expose deterministic, versioned contracts and stable error semantics to authorized consumers.
- **FR-D2601-05:** The system shall make lifecycle transitions explicit and reject invalid or stale transitions.
- **FR-D2601-06:** The system shall support idempotent retry where duplicate execution could create duplicate business effects.
- **FR-D2601-07:** The system shall expose operational status and actionable failure reasons without leaking secrets or cross-tenant data.

### Financial control requirements
- Use decimal/fixed-precision arithmetic with currency-specific scale; never binary floating point for money.
- Posted journal entries balance by currency and legal entity/ledger rules; enforce period status and source-document references.
- Payment lifecycle distinguishes initiated, authorized, captured, failed, reversed, refunded and unknown/pending states as supported by provider.
- Invoice numbering, tax calculation, rounding, fiscal document rules and financial finality require jurisdiction-specific approval.

### Reconciliation
- Reconcile operational documents, stock movements, payment provider/bank settlement and journal postings.
- Define tolerances, suspense/exception handling, safe retry and reversal procedures; no silent write-off.

### Security and governance controls
- Define assets, actors, trust boundaries, abuse cases and security assumptions.
- Apply least privilege, tenant/org scope, default deny, secure secret storage, encryption in transit/at rest and audit.
- Personal/sensitive data requires purpose limitation, minimization, retention schedule and controlled access/export/deletion.
- Jurisdiction-specific legal conclusions require qualified reviewer, cited source, effective date and recorded approval.

### Evidence requirements
- Map each requirement to implementation artifact, automated test, execution result and reviewer.
- Include negative, boundary, concurrency, retry, tenant-isolation, migration and failure-path tests.
- Record environment, commit SHA, test command, tool versions, results and unresolved defects.
- Do not mark accepted based solely on a document, code inspection or a test that was not executed.

## 5. Data and contract requirements
- Identify aggregates, entities, identifiers, tenant/org keys, relationships, uniqueness, indexes and retention.
- Define canonical field names, types, nullability, precision, units, time zone semantics and validation.
- Use explicit status enums and versioned request/response/event schemas; avoid ambiguous free-text state.
- Define source-of-truth ownership and read-model/projection behavior.
- Define migration, backfill, compatibility and rollback requirements before schema changes.

## 6. Security, privacy and audit
- Authenticate the principal; authorize every use case with default-deny behavior.
- Derive tenant context from trusted identity/membership resolution; never trust a client-supplied tenant ID by itself.
- Prevent IDOR and cross-tenant access through scoped queries, constraints and negative tests.
- Apply data minimization, purpose limitation, retention and secure export/deletion controls where personal data is involved.
- Record security-relevant and consequential actions; protect logs from secret/token/credential leakage.

## 7. Reliability, concurrency and failure handling
- Specify timeout, retry, backoff, idempotency, deduplication and dead-letter/recovery behavior.
- Use transactions for atomic domain changes and the outbox for reliable event publication.
- Define optimistic/pessimistic concurrency and stale-version handling for shared resources.
- Define compensating action/reversal behavior; do not silently delete posted facts.
- Make unknown external outcomes visible and reconcilable.

## 8. Observability and operations
- Emit structured logs with request/correlation ID, tenant-safe identifiers, action and outcome.
- Define metrics for volume, latency, error rate, backlog, reconciliation exceptions and critical business invariants.
- Define alerts with owner, severity, runbook link and escalation route.
- Document support diagnostics and safe operator actions; prohibit manual DB edits as routine remediation.

## 9. API, event and integration design
- Document endpoint/operation, method, path, authorization scope, request/response schema and error cases.
- Document event name, version, producer, consumer, delivery semantics, dedupe key and schema evolution.
- Use provider adapters for external systems; validate signatures and replay windows for inbound webhooks.
- Document compatibility policy and contract tests for every consumer.

## 10. Test and acceptance strategy
- Unit tests: domain invariants, validators, state transitions and calculations.
- Integration tests: database constraints, migrations, transactions, outbox and adapter contracts.
- API/contract tests: schema, authorization, tenant isolation, error envelope and compatibility.
- End-to-end tests: primary journey, exception journey, retry/replay and reconciliation.
- Security tests: IDOR, privilege escalation, forged context, revoked membership and data leakage.
- Reliability tests: duplicate delivery, timeout, partial failure, concurrent update and recovery.

Acceptance criteria (must be evidenced, not merely asserted):
- **AC-D2601-01:** All in-scope requirements have an owner and traceable implementation/test evidence.
- **AC-D2601-02:** Positive and negative authorization tests pass for tenant and organization boundaries.
- **AC-D2601-03:** All lifecycle transitions and prohibited transitions are tested.
- **AC-D2601-04:** Idempotency, concurrency and failure-recovery behavior is demonstrated.
- **AC-D2601-05:** Database migrations apply cleanly in a disposable environment and are repeatable according to migration policy.
- **AC-D2601-06:** Open decisions and known limitations are listed with owners and due dates.
- **AC-D2601-07:** A named reviewer records ACCEPT, ACCEPT WITH CONDITIONS or REJECT with evidence.

## 11. Required artifacts and evidence
- Approved domain/API/event/data contracts and version identifiers.
- Migration files and schema diff, where applicable.
- Automated test report with command, environment, commit SHA and result.
- Threat/abuse-case review and permission matrix.
- Operational dashboards, alerts and runbooks where applicable.
- Defect register, waivers and owner approvals.
- Traceability links from requirements to code, tests and acceptance.

## 12. Open decisions — do not silently resolve
- Product owner: confirm business policy, persona priorities and acceptance thresholds.
- Domain owner: confirm terminology, lifecycle, exceptions and operating procedures.
- Architect: confirm aggregate boundaries, persistence and integration contracts.
- Security/privacy owner: confirm risk classification, access and retention.
- Legal/tax/regulatory expert: confirm jurisdiction-specific obligations where applicable.
- Operations owner: confirm SLO, capacity, recovery and support responsibilities.

## 13. Dependencies and sequencing
- Upstream dependencies: Phase 2.6 specification and implementation repository.
- Required milestone: Before Phase 2.7.
- Downstream consumers must not implement against unapproved or unstable contracts.
- Changes to shared contracts require impact analysis, versioning and regression evidence.

## 14. Review and approval record
| Role | Name | Decision | Date | Evidence / comments |
|---|---|---|---|---|
| Product owner | Pending | Pending | Pending | Pending |
| Domain owner | Pending | Pending | Pending | Pending |
| Solution architect | Pending | Pending | Pending | Pending |
| Security / compliance reviewer | Pending | Pending | Pending | Pending |

> **Document control:** This is a structured draft generated from the approved master document register's purpose/dependency description. It requires domain-specific review and completion of open decisions. It is not evidence of implemented behavior or legal compliance.