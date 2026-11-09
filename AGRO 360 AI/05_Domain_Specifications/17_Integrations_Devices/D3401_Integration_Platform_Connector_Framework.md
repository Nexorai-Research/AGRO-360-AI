# D3401 — Integration Platform & Connector Framework

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored framework. No provider is contracted; no integration is promised. Not approved. |
| Owner / reviewers | Integration lead (owner); Security owner, Architect, Product owner |
| Sources | Doc 06; Blueprint V1.0 §9.4; D2709; UC-271–273, 411–419, 425 |
| Depends on | Platform architecture; security |
| Required before | Connector framework (R4 for messaging; R8 for others) |

## 1. Principles
Every external system sits behind an adapter with a stable internal interface; domain code never calls vendors directly; connectors are configured per tenant, observable, rate-limited and replaceable; do not promise an integration until official API access, terms, sandbox, data rights and credentials are verified; if no supported API exists, offer controlled import/export or operator-assisted workflow.

## 2. Connector model
| Item | Content |
|---|---|
| Capability manifest | provider, version, category, supported operations, auth type, data mapped, rate limits, timeouts, retry policy, idempotency support, webhook events, health checks, support owner, data-residency notes |
| Connection | tenant-specific configuration: credential reference (never raw), endpoints, mappings, enabled operations, environment (sandbox/production) |
| Mapping | field-level transforms between canonical contracts and provider schemas, versioned, testable |
| Job/run | execution record with status, attempts, errors, correlation id |
| Certification | test suite proving the adapter meets the interface contract before listing in the catalogue (UC-425) |

## 3. Lifecycle
Design → sandbox implementation → contract tests with fake and real sandbox → security review → certification → pilot with one tenant → general availability → monitoring → version upgrade/deprecation. Provider changes tracked; breaking changes handled by new adapter versions.

## 4. Runtime behaviours
- Outbound: calls from workers via the outbox; timeouts, retries with backoff and jitter, circuit breakers, per-provider and per-tenant rate limiting, bulkheads, dead-letter queue and replay tooling.
- Inbound webhooks: dedicated endpoint per connector/tenant, signature verification over the raw body, timestamp window, replay protection, dedupe on provider event id, quick acknowledgement, asynchronous processing, quarantine for unknown references.
- Idempotency: deterministic provider references; unknown outcomes recorded as such and reconciled (as in D2707).
- Secrets: vault references, rotation, per-tenant scoping, no secrets in logs.
- Data: field allow-lists on payloads, personal-data minimisation, retention of raw payloads limited.

## 5. Connector categories
Payments/banking (D3402), messaging (D3403), hardware adapters (D3404), external agriculture data and IoT (D3405), tax/e-invoice gateways (D3102), accounting export (Tally/generic), manufacturer/supplier catalogues, marketplace (later), partner portals (S04). Each category has a canonical interface in `packages/contracts`.

## 6. Observability and operations
Connector health dashboard (success rate, latency, queue depth, last success), alerts with owners, audit of configuration changes, usage metering per tenant (UC-423), support tools for replaying/inspecting runs with redaction.

## 7. Governance
Catalogue (UC-425) lists certified connectors and their status; adding a connector needs architecture and security approval; deprecation policy; documented SLAs of third parties are not assumed.

## 8. Tests
Contract tests per adapter (fake provider including 5xx, timeouts, duplicates, out-of-order); webhook tamper/replay; retry and DLQ replay; rate limiting; secret handling; tenant isolation of connections; mapping unit tests.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3401-OD-01 | Which connectors are in the first release | Product owner |
| D3401-OD-02 | Build vs buy for iPaaS-style capabilities | Architect |
| D3401-OD-03 | Webhook endpoint hosting and isolation model | Architect + Security |
| D3401-OD-04 | Raw payload retention | Privacy |

## 10. Acceptance criteria
- AC-D3401-01: Framework supports all behaviours in §4 with a reference adapter passing certification.
- AC-D3401-02: No domain module imports a vendor SDK directly (architecture test).
- AC-D3401-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
