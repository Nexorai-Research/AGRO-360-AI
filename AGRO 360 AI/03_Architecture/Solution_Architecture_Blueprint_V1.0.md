# AGRO 360 AI — Solution Architecture Blueprint V1.0

Version 1.0 | 1 November 2026 | Status: APPROVED by the product owner on 2026-11-01 (see 01_Governance/Approval_Record_V1.0.md); superseded where it differs by Software Architecture Document V3.0
Scope: end-to-end solution architecture reconciled against Doc 04, Phase 2.3–2.7, the 28-document set, the 83-entry completion pack, and the 425 feature / use-case catalogue.

> **Status rules.** Items marked **[BASELINE]** come from existing approved-direction documents. Items marked **[RECOMMENDED]** are this blueprint's proposal and need a named owner's approval before they become decisions. Items marked **[OPEN]** are not decided here. Nothing in this document claims code exists or has been verified.

---

## 0. Executive summary

AGRO 360 AI is a **multi-tenant agro-retail ERP** (POS, inventory with batch/expiry, procurement, credit/udhari, GST accounting, agri-compliance) with an AI layer and an offline-capable edge. The correct shape for it is:

1. **A modular monolith** (NestJS/TypeScript) on **PostgreSQL**, with hard module boundaries enforced by tooling, not convention.
2. **Strongly consistent core, eventually consistent edges.** Stock, money, tax and numbering are posted synchronously in one DB transaction. Notifications, reporting, AI, connectors and sync are asynchronous via a transactional outbox.
3. **Pooled multi-tenancy with Row-Level Security** as the default, with an upgrade path to dedicated databases for enterprise tenants.
4. **Python AI services as a separate, advisory-only tier** that can only act through typed, approval-gated domain commands.
5. **Offline as a bounded, per-command capability**, designed in from day one but delivered last (the use-case catalogue places it in phase P5).

The biggest architectural risk is not technology. It is **requirements shape**: the catalogue has three incompatible module taxonomies, ~25 overlapping use cases between UC-001–280 and UC-281–425, and a traceability matrix whose feature↔use-case links are numeric coincidences (§2). Fix that before sizing or building.

---

## 1. Architectural drivers

### 1.1 Quality attributes (ranked)

| # | Attribute | Why it ranks here | Architectural consequence |
|---|---|---|---|
| 1 | Tenant isolation | Multi-tenant SaaS holding financial + farmer personal data | RLS on every table, tenant context in every job/cache/file/event/AI call |
| 2 | Financial & stock correctness | Wrong stock/ledger = direct money loss and statutory exposure | Append-only ledgers, double-entry, synchronous atomic posting, idempotency |
| 3 | POS responsiveness | Counter billing is the daily revenue path | Isolated worker pools, indexed hot paths, no AI/reporting on the request path |
| 4 | Recoverability & auditability | Statutory records, disputes | PITR, immutable audit, reversals not deletes |
| 5 | Offline resilience | Rural connectivity | Bounded offline command allowlist, durable journal, server adjudication |
| 6 | Evolvability | 425 features, 24 modules, small team | Modular monolith, contract-first, fitness functions |
| 7 | Operability | Small ops capacity | Few deployables, managed services, strong telemetry |
| 8 | Cost | SMB retail price point | Pooled tenancy, no Kafka/K8s until measured need |

### 1.2 Constraints (non-negotiable, from existing governance)

- Independent `agro360-ai` repo; `ganesh-agroshop` stays read-only reference. **[BASELINE]**
- PostgreSQL central OLTP; reviewed SQL migrations; append-only stock movements; immutable posted journals; transactional outbox; idempotency; no last-write-wins for stock or money; no AI direct DB writes. **[BASELINE]**
- Tenant topology, identity provider, cloud/region, tax jurisdiction, costing, invoice numbering, offline finality, payment provider, SLO/RPO/RTO are **not** silently decided — §14 gives recommendations for owners to approve.

---

## 2. Use-case and feature validation (findings that shape the architecture)

Method: parsed all 425 feature rows of the Traceability Matrix V1.0, compared feature names to use-case titles, checked IDs, dependencies and phase ordering, and read every UC title (UC-001–425). *Limit:* I verified IDs and titles across all UC documents programmatically; I did not read every acceptance-criteria paragraph of each use case.

### 2.1 Integrity checks that passed
- UC-001–UC-425 are all present in the consolidated specification and in the matrix; no ID gaps.
- 280 source features + 145 V2 additions = 425 rows; all dependency references resolve to existing UC IDs (0 broken).

### 2.2 Findings

| # | Finding | Evidence | Architecture impact |
|---|---|---|---|
| V-1 | **Feature↔UC links are numeric coincidences, not coverage.** SRC-n is linked to UC-n by number only. | 270 of 280 source features share **zero** title words with their linked UC (e.g. "Fertilizer product master" → UC-011 "Assign Plan and Module Entitlements"). The matrix itself says "not approved semantic coverage". | Cannot size scope or claim coverage from the matrix. A semantic re-map (many-to-many) is a prerequisite to MVP freeze. |
| V-2 | **Three module taxonomies.** 26 feature modules + "Premium/Enterprise" (source), 16 UC modules M01–M16 (V1), M17–M24 (V2 proposed). | Cross-tab: source Modules 04, 05, 07, 18, 22, 23, 25 each straddle two UC modules; "Premium/Enterprise" (20) splits over M15/M16. | Pick **one** module taxonomy for code. This blueprint uses the 16 UC modules (+ M17–M24 folded in, §4). |
| V-3 | **~25 overlapping use cases** between UC-001–280 and UC-281–425. | e.g. Quotation 122↔281, Sales Order 123↔282, Sales Return 127↔285, GRN 098↔296, 3-way match 101↔297, Stock reservation 082↔299, In-transit 087↔300, Landed cost 107↔305, Negative stock 081↔307, Cash drawer 131↔292, CoA 176↔352, Journal voucher 182↔354, Bank rec 187↔359, Period lock 195↔364, Offline POS 274↔391, Backup 276↔401. | Double-implementation risk. Treat V2 items as **extensions/refinements** of the V1 use case, not new modules; one owner module per capability. |
| V-4 | **145 V2 use cases have no real phase/priority/dependencies.** | All 145 carry "Draft assignment — verify"; dependencies read "Exact dependencies require module design review". | Cannot sequence them. Excluded from MVP architecture; accommodated by extension points only. |
| V-5 | **Phase-order violations in V1.** | UC-033 (P1) depends on UC-279 (P2); UC-037 (P1) depends on UC-246 (P2). | Pull the two dependencies into P1 or relax the dependency. |
| V-6 | **MVP is very large.** | 132 of 280 V1 use cases are P1; 121 are P1 *and* Must. | A "P1" release is essentially a full ERP. Needs a thinner **walking skeleton** (§12) and a re-cut P1. |
| V-7 | **Offline is scheduled last but architected first-class.** | UC-274 Offline POS = P5; Doc 04 §10 treats offline as first-class. | Design seams now (command envelope, idempotency, sequences, local-first-safe numbering); build late. |
| V-8 | **Terminology drift.** | UC set says "Franchise"; architecture says "Tenant"; features say "Shop"; platform has Legal Entity / Branch / Warehouse. | Fix a glossary (D2701): **Franchise = Tenant**, Shop = Branch (store). |
| V-9 | **Two phase vocabularies.** | UC phases P1–P5 vs documentation phases 2.6–3.8. | Keep both but publish a mapping (§12.2). |
| V-10 | **Duplicate/near-duplicate feature.** | "Supplier quotation comparison" appears twice (Module 13 and Module 22). | Deduplicate in re-map. |

### 2.3 Features with weak or no use-case coverage (after reading all 425 titles)

| Feature area | Features affected | Where it stands |
|---|---|---|
| Warehouse & logistics execution | Rack/shelf/bin mapping, loading/unloading records, vehicle assignment, route planning, OTP delivery confirmation, transport cost | Only UC-126 (challan) and UC-314 (capacity). **Gap.** |
| POS hardware | Thermal printer, QR billing, weighing scale, RFID, digital shelf labels, IoT temp/humidity, camera shelf | Only UC-059, 089, 120. No device-integration use case. Covered by planned D3404. **Gap in UC catalogue.** |
| RFQ / supplier quotation comparison | Quote collection, comparison, supplier delivery reliability | Referenced by Doc 04 entities (RFQ/SupplierQuote) but **no UC**. |
| Margin & pricing intelligence | Margin protection alerts, competitor price entry, discount impact simulation, price-change approval | Only UC-133, 262. **Partial.** |
| Village Demand Digital Twin | Crop heatmap, rainfall/sowing simulation, shortage map, what-if | UC-157 only (village master). **Gap** (likely intentionally deferred). |
| Voice OS | Voice billing, conversational nav, spoken analytics | UC-265 only (P5, Could). **Mostly gap.** |
| Control tower | Expansion simulator, quarterly roadmap, supplier/customer concentration risk | UC-361/362/377 partial. **Gap.** |
| WhatsApp reporting | Daily/weekly/monthly reports, owner-controlled chatbot, supplier order notices | Only generic UC-243. **Partial.** |
| Workflow builder | "Custom workflow builder" | Doc 28 specifies it; **no UC**. |
| Staff training assistant, image product search | — | No UC. |

Reading: the catalogue is strong on platform, finance and compliance and **thin on warehouse execution, device integration, RFQ and pricing intelligence** — the very features that differentiate an *agro* ERP from generic retail.

### 2.4 What I recommend before architecture is frozen
1. Semantic re-map of 425 features ↔ UCs (many-to-many, with reviewer and rationale).
2. Merge the ~25 overlap pairs; V2 rows become "extension" tags on V1 UCs.
3. Add UCs for the §2.3 gaps that survive Product Owner review (or record them as explicitly out of scope).
4. Re-cut P1 to a thin MVP (§12.1).

---

## 3. System context (C4 level 1)

```
                         +--------------------------+
 Owner / Manager  -----> |                          | ----> Payment gateway / UPI   (adapter)
 Cashier / Staff  -----> |       AGRO 360 AI        | ----> WhatsApp / SMS / Email  (adapter)
 Accountant       -----> |  (multi-tenant platform) | ----> GST / e-invoice / e-way (adapter, later)
 Field officer    -----> |                          | ----> Bank statements         (import/adapter)
 Farmer / Dealer  -----> |                          | <---- Manufacturer / supplier feeds
 Medhavya support -----> |                          | ----> LLM provider (governed)
                         +--------------------------+
                           ^        ^         ^
                 Barcode/printer/scale   Weather/soil/IoT   Tally / accounting export
```

External systems sit behind adapters. No domain rule is bound to a vendor. **[BASELINE]**

## 4. Container view (C4 level 2)

```
 Clients                                  Central platform (cloud)
 -------                                  ------------------------------------------------
 React web / PWA  ---HTTPS---> [CDN/WAF] -> [API gateway/ingress]
 Flutter mobile   ------------------------------|
 Platform console ------------------------------|
                                                v
                              +-------------------------------+
                              |  apps/api   NestJS modular    |  stateless, N replicas
                              |  monolith (domain modules)    |
                              +---------------+---------------+
                                              | (same DB tx)
        +-------------------+--------+--------+-----------+------------------+
        v                   v        v                    v                  v
  PostgreSQL primary   Redis      Object storage     apps/worker        services/ai (Python)
  (OLTP, RLS, ledgers) (cache,    (S3-compatible)    (BullMQ: outbox    (FastAPI: forecast,
  + read replica       queues,                        relay, notify,     OCR, RAG, scoring)
  + PITR backups       rate lim.)                     connectors,
                                                      projections)

 Branch site (optional, later)
 -----------------------------
 POS client -> [Edge runtime: local API + encrypted SQLite journal + outbox + sync agent] ==sync==> /api/v1/sync
```

Deployables (kept deliberately few): `api`, `worker`, `ai` (and later `edge`). One database cluster. **[RECOMMENDED]**

---

## 5. Module architecture (bounded contexts)

### 5.1 Module map — one owner per capability

Taxonomy: the 16 UC modules, with V2 M17–M24 folded in as extensions (V-3).

| Module | Owns | V2 extensions folded in | Depends on (public ports only) |
|---|---|---|---|
| **M01 Platform/Tenant** | Tenant (franchise), plans, entitlements, usage limits, platform users, global master data | M24: UC-421–424 subscription, entitlements, metering, white-label | — |
| **M02 Identity & Access** | Users, roles, permission matrix, sessions, devices, approval limits, branch scoping | M23: UC-392, 398, 399, 404 | M01 |
| **M03 Org & Config** | Company, licences register, branches, warehouses, FY, tax config, document series, payment modes | — | M01, M02 |
| **M04 Catalogue** | Product, SKU, variants, UOM+conversions, HSN/GST, pricing, regulated flags | M17: UC-288–290; M19: UC-316–322 attributes | M03 |
| **M05 Inventory** | Stock movement ledger, balances, batches, expiry, transfers, counts, reservations, valuation | M18 entire block | M04, M03 |
| **M06 Procurement** | Supplier, requisition, PO, GRN, bill + 3-way match, purchase returns, supplier ledger | M18: UC-296–298, 301, 311 | M04, M05, M10 |
| **M07 Sales/POS** | Invoice, quotation/order, returns/credit notes, discounts, shifts/drawer, delivery | M17 entire block | M04, M05, M09, M10, M11 |
| **M08 Customer/Farmer** | Customer, farm, crop plan, consent, complaints | M20 entire block | M03 |
| **M09 Credit & Collections** | Credit limits/terms, receipts, allocation, ageing, reminders | — | M08, M10 |
| **M10 Finance** | CoA, journal engine, vouchers, bank, statements, period lock, reversals | M21 entire block | M03 |
| **M11 Compliance & Tax** | GST returns data, licence enforcement, registers, restricted ingredients | M19: UC-323–335 | M04, M05, M07 |
| **M12 Workforce** | Employee, attendance, payroll, commissions | — | M02 |
| **M13 Reporting** | Read projections, dashboards, reports, scheduled delivery | M22 UC-371, 373, 379–381 | reads projections only |
| **M14 Communications** | Templates, channels, campaigns, logs, opt-out, in-app notifications | — | M08 (consent) |
| **M15 AI** | Gateway, assistant, forecasts, recommendations, OCR, governance | M22 remainder | domain **APIs only** |
| **M16 Integration & Reliability** | Payments, public API, webhooks, offline sync, backup, data import, monitoring, security | M23 remainder; M24 UC-411–420, 425 | all (via events/commands) |

### 5.2 Enforced rules (fitness functions in CI)

1. A module may import **only** another module's `public/` directory (ports + DTO/event types). Enforced with `dependency-cruiser` (fail the build).
2. **No cross-module table access.** Each module owns a Postgres schema (`inventory`, `sales`, `finance`, …); DB roles per module are granted access to their schema only. Cross-schema FKs are allowed only to `platform.tenant` and to reference IDs (no joins in write paths).
3. **No direct stock-balance or journal-balance mutation API** exposed anywhere. **[BASELINE]**
4. Domain layer has no framework imports (pure TS). Application layer orchestrates; infrastructure adapts.
5. Every public command takes `{tenantContext, actor, idempotencyKey, correlationId}`.

### 5.3 Module internal structure

```
modules/inventory/
  public/        # ports, command/query DTOs, event schemas (the only importable surface)
  domain/        # aggregates, value objects, domain services, invariants (pure)
  application/   # command handlers, query handlers, sagas
  infrastructure/# drizzle repos, projections, adapters
  api/           # controllers, OpenAPI, permission decorators
  tests/         # unit, integration (real PG), contract
```

---

## 6. Multi-tenancy architecture

**[RECOMMENDED]** Tenancy model: **pooled (shared schema) + RLS as the default; "silo" (dedicated database) as a contractual upgrade.**

| Option | Isolation | Ops cost | Tenant-count scaling | Verdict |
|---|---|---|---|---|
| Shared schema + RLS | Logical, DB-enforced | Lowest | Excellent | **Default** |
| Schema per tenant | Stronger | Migration fan-out grows linearly | Poor past ~1–2k tenants | Reject |
| DB per tenant | Strongest | Highest | Poor, but fine for a few | **Optional silo tier** |

Why: target tenants are SMB agro shops (many, small). Schema-per-tenant makes every migration an N-way operation. RLS enforced by the database is far safer than app-layer `WHERE tenant_id = ?` alone.

### 6.1 RLS pattern

```sql
-- every tenant-owned table
ALTER TABLE inventory.stock_movement ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.stock_movement FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory.stock_movement
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
```

- App connects as a **non-owner role without BYPASSRLS**. Migrations run as a separate role. A platform-admin role is a distinct, audited path.
- Tenant context is set per transaction: `SET LOCAL app.tenant_id = $1` inside a `withTenant(ctx, fn)` helper (compatible with PgBouncer transaction pooling). No tenant context ⇒ zero rows (the `true` flag returns NULL), not all rows.
- Tenant identity comes **only from the verified token** (franchise code is resolved to `tenant_id` at login — UC-021), never from request bodies.
- Composite keys: `(tenant_id, id)` and composite FKs `(tenant_id, parent_id)` prevent cross-tenant references even if a bug slips through.

### 6.2 Tenant context propagation (must hold everywhere)

| Surface | Mechanism |
|---|---|
| HTTP | Auth guard → `TenantContext` (request-scoped) |
| DB | `SET LOCAL` per tx + RLS |
| BullMQ jobs | `tenantId` mandatory in job payload; worker re-establishes context; jobs without it are rejected |
| Redis | Key prefix `t:{tenantId}:`; lint rule bans un-prefixed keys |
| Object storage | Key prefix `tenants/{tenantId}/`; signed URLs only, short TTL |
| Events | `tenant_id` in envelope; consumers re-validate |
| AI | Retrieval filter + tool scope derived from the same context; no cross-tenant embedding index without a tenant filter |
| Logs/metrics | `tenant_id` label (logs); metrics use tenant *tier*, not raw ID, to avoid cardinality blow-up |

### 6.3 Org hierarchy inside a tenant
`Tenant (Franchise) → Legal Entity → Branch (Store) → Warehouse (Godown) → Location`. Scoped authorization narrows by branch (UC-030). `tenant_id` always present; `legal_entity_id`/`branch_id` required where the row is branch-scoped.

---

## 7. Identity, authorization & approvals

- **Identity:** OIDC. Keycloak is the candidate **[OPEN: TECH-009]**. Recommended topology: **one realm, tenant as a claim**, not realm-per-tenant (realms don't scale to thousands). Login screen takes franchise code (UC-021) → resolves tenant → token carries `tid`, `sub`, `roles`, `branch_scope`, `device_id`. Enterprise SSO (SAML/OIDC federation, Doc 26) is added per tenant as an identity-provider link.
- **Authorization:** default-deny, layered:
  1. **RBAC** (role → permission, UC-028/029).
  2. **Scope** (tenant → entity → branch, UC-030).
  3. **ABAC / contextual** (amount, product class, time, device trust, shift open).
  4. **Approval limits** (UC-034, 133, 114) via a policy engine (Doc 28).
  Implemented as `packages/authz`, a pure library: `decide(subject, action, resource, context) → {allow, obligations, reason, policyVersion}`. NestJS guards call it; application services call it again (never UI-only).
- **Approvals are bound** to exact payload hash, actor, amount, expiry, policy version. A changed payload invalidates the approval. **[BASELINE]**
- **Sensitive actions** (price override, invoice cancel, stock adjustment, period unlock) require maker-checker and write an immutable audit event.
- **Platform support access** (UC-014 impersonation) is time-boxed, reason-coded, customer-visible, and audited; never silently.

---

## 8. Data architecture

### 8.1 Principles
- UUIDv7/ULID IDs (time-ordered → index locality). `tenant_id` on every business row.
- Money: `NUMERIC(19,4)` + ISO currency; never float. Quantity: `NUMERIC(18,6)` + explicit UOM. **[RECOMMENDED; finalize in UOM ADR — GAP-012]**
- Timestamps UTC; business dates stored as `date` + branch IANA timezone.
- Soft state via status + effective dating; hard deletes forbidden for ledger/financial/audit data. Personal-data deletion = anonymization (UC-160), preserving ledger integrity.

### 8.2 The two ledgers

**Stock ledger (M05)** — append-only `stock_movement`:
`(tenant_id, id, branch_id, warehouse_id, sku_id, batch_id, movement_type, qty_in_base, uom_id, qty_txn, unit_cost, source_type, source_id, source_line_id, posted_at, posted_by, reversal_of_id, idempotency_key)`

- `stock_balance(tenant_id, warehouse_id, sku_id, batch_id, on_hand, reserved, …)` is a **transactionally maintained projection** (same tx as the movement), not an async one — async would let two POS terminals oversell.
- Negative-stock guard is a single atomic statement: `UPDATE stock_balance SET on_hand = on_hand - :q WHERE … AND on_hand - reserved >= :q` (0 rows ⇒ reject / escalate). UC-081 already sets the default; UC-307 makes exceptions configurable **[OPEN: GAP-013]**.
- Lock ordering: always process lines sorted by `(sku_id, batch_id)` to avoid deadlocks.
- Nightly reconciliation job: `Σ movements == balance`; mismatch ⇒ exception queue (UC-090 for inventory↔GL).
- Corrections = compensating movements (`reversal_of_id`). Never UPDATE/DELETE (revoke those privileges at DB level + trigger).

**Journal (M10)** — `journal` + `journal_line`, immutable once `status = POSTED`:
- DB constraint trigger (deferred) enforces `Σ debit = Σ credit` per journal at commit.
- Posted rows protected by trigger; corrections via linked reversal journals (UC-197).
- Period lock (UC-195) checked in posting service **and** by DB trigger (defence in depth).
- Every journal line carries `source_type/source_id` for drill-down and for reconciliation.

### 8.3 Document numbering (invoice/PO/GRN) **[OPEN: tax + invoice numbering]**
`document_series(tenant_id, branch_id, doc_type, fy, prefix, next_no)`; allocation uses `SELECT … FOR UPDATE` in the commit transaction ⇒ **gapless, ordered** per series. One series per branch (and per counter if contention appears). Offline branches receive **pre-allocated number blocks** (so no collision), and the policy for gaps/voids is a legal decision per jurisdiction.

### 8.4 Costing **[OPEN: GAP-015 — finance owner]**
Recommended starting point: **weighted-average cost per (warehouse, SKU)** with **batch-level cost layers recorded** (so recall/expiry loss and batch profitability are computable), and landed cost allocation (UC-107) applied at GRN bill match. FIFO/standard costing remain pluggable via a `CostingStrategy` port. The decision must be signed off by finance before M5 posting.

### 8.5 Scale and partitioning
- Range-partition (by month) `stock_movement`, `journal_line`, `audit_event`, `outbox` once the hot set exceeds comfortable index size; hash sub-partition by `tenant_id` only if single-tenant volume demands.
- Partial indexes for hot paths (open invoices, unposted outbox, active batches).
- Read replica for reporting/exports; reporting never reads the primary at peak.
- Archival tier for closed fiscal years (object storage + retained summaries); legal retention periods **[OPEN: privacy/retention]**.

### 8.6 Read models
Dashboards/search/reports use **rebuildable projections** (M13), fed by outbox events or SQL materializations. Never the source of truth. Full-text/multilingual product search (UC-264): start with PostgreSQL `pg_trgm` + `unaccent`/transliteration tables; adopt a search engine only if measured need.

---

## 9. Critical flows and transaction boundaries

### 9.1 POS invoice commit (the golden path)

```
POST /api/v1/sales/invoices  (Idempotency-Key, client_command_id, expected_version)
 │
 ├─ guard: authn → tenant ctx → authz(decide) → shift open? → licence/regulated checks (M11)
 ├─ BEGIN (tenant ctx set)
 │   1. idempotency check (unique tenant+key) → return original result if replay
 │   2. price/tax resolve (M04/M03 read ports)  [snapshot onto lines]
 │   3. credit check (M09 port) if credit sale
 │   4. allocate document number  (series row lock)
 │   5. FEFO batch pick + stock issue → stock_movement + balance guard (M05 port)
 │   6. persist invoice + lines + payment allocations (M07)
 │   7. post journal via Finance PostingPort (M10)         ← synchronous, same tx
 │   8. receivable/ledger entries (M09) if credit
 │   9. audit event + OUTBOX rows (InvoiceCommitted, StockMovementPosted, JournalPosted)
 ├─ COMMIT   (all-or-nothing)
 └─ async (worker): invoice PDF, WhatsApp share, loyalty, projections, AI features
```

**Decision (RECOMMENDED):** finance posting is **synchronous in-process via a port**, not event-driven, for sales/purchase/receipt. Rationale: a modular monolith gives atomic cross-module commit for free; eventual posting would create a window where stock is gone but books are not. Trade-off: couples POS latency to posting rules — mitigate with a compiled, cached posting-rule set and a p95 budget. Revisit async-with-exception-queue only if profiling demands it.

### 9.2 Goods receipt
PO → GRN (partial allowed, rejected/damaged split) → stock-in movement per batch (mfg/expiry captured) → GRNI accrual journal → supplier bill with **3-way match** → payable. Over-receipt tolerance and PO approval thresholds **[OPEN: GAP-014]**.

### 9.3 Payment/receipt & allocation
Receipt posts a journal and an unapplied-amount balance; allocation (UC-165) is a separate command constrained by `Σ allocations ≤ unapplied` and idempotent. Gateway payments use an explicit lifecycle `INITIATED → PENDING → CAPTURED | FAILED | UNKNOWN`; **UNKNOWN** is a first-class state resolved by webhook or reconciliation, never auto-retried blindly.

### 9.4 Reliable messaging

```
domain tx { rows + outbox_message } ─commit→ relay (worker; SKIP LOCKED batches)
  → BullMQ / handlers  → idempotent consumers (processed_event table) → projections/connectors
failures → bounded retry w/ jitter → DLQ → replay tool (audited)
```
At-least-once everywhere; exactly-once *effects* via idempotency keys. Event envelope per Doc 04 §9. **[BASELINE]**

### 9.5 Offline (design now, build in P5) **[BASELINE direction; policy OPEN]**
Per-command class: `ONLINE_ONLY | OFFLINE_READABLE | OFFLINE_DRAFTABLE | OFFLINE_POSTABLE`. Recommended initial allowlist for postable: cash/UPI-intent POS sale within a per-device value cap and a stock-reservation allowance; **all** of: price override, credit sale beyond cached limit, stock adjustment, period actions, returns of unknown invoices ⇒ online only. Sync: durable local journal → authenticated push → dedupe `(tenant, device, idempotency_key)` → validate against *current* server state → apply or `NEEDS_REVIEW`. Never LWW for money/stock. Negative stock created by offline replay is surfaced as an exception, not silently accepted.

---

## 10. Cross-cutting architecture

### 10.1 Security (defence in depth)
- Edge: WAF, TLS 1.2+, HSTS, rate limiting (per tenant/user/IP), request size caps.
- App: input validation (schema), output encoding, CSRF for cookie flows, strict CORS, security headers, dependency + container + secret scanning in CI.
- Data: encryption at rest (managed KMS), field-level encryption for high-sensitivity PII (e.g. KYC doc numbers), key rotation, no secrets in code/logs/prompts.
- Secrets: external vault; DB stores credential *references*.
- Audit: append-only `audit_event` (who, tenant, entity, action, target, before/after hash, outcome, correlation ID); tamper-evident hash chain for finance-relevant events.
- Threat model (D3604) must cover: IDOR across tenants, replay, privilege escalation, malicious uploads/OCR, prompt injection, webhook spoofing, lost devices.

### 10.2 Privacy
Personal data inventory per module; purpose-bound consent (UC-147) enforced at the communications and analytics boundaries; retention/deletion workflow (UC-405); anonymization (UC-160) preserves ledgers. Legal basis per jurisdiction **[OPEN]**.

### 10.3 Observability
OpenTelemetry traces (HTTP → DB → queue → worker → AI), RED metrics per endpoint, USE metrics per resource, business SLIs (invoice commit success rate, outbox lag, sync lag, reconciliation mismatches), structured JSON logs with redaction. Alert on **business invariants**, not only CPU.

### 10.4 Resilience
Timeouts + circuit breakers on every outbound call; bulkheads (separate worker pools: POS-adjacent, notifications, connectors, AI, reports); graceful degradation (POS works with AI, WhatsApp and reports down); PITR backups + tested restores; zero-downtime migrations using expand→migrate→contract.

### 10.5 Performance budgets (hypotheses — to be approved/measured in D3602/D3703)
| Path | Target (p95, server-side) |
|---|---|
| POS invoice commit (≤20 lines) | < 300 ms |
| Product/barcode lookup | < 80 ms |
| Stock availability query | < 100 ms |
| Standard report (month) | < 3 s (replica/projection) |
These are **starting hypotheses, not commitments**. Design for 1 tenant ≈ 5 branches × 5 concurrent counters; scale tests at 10× that.

### 10.6 API design
REST + OpenAPI 3.1, contract-first (`packages/contracts`), versioned `/api/v1`, cursor pagination, RFC-7807-style errors with stable codes, `Idempotency-Key` on every mutating call, `expected_version` for optimistic concurrency, ETags for cacheable reads. Commands for state changes (`POST /…/{id}:finalize`), queries for reads. Consumer-driven contract tests for web/mobile/edge.

---

## 11. AI architecture (advisory tier)

```
 user ─> API (authz, tenant) ─> AI Gateway ─> risk tier (T0–T3)
                                   │              │
                         scoped retrieval (RAG)   typed tool registry (MCP) ──> domain APIs (never SQL)
                                   │              │
                           model provider    simulation/dry-run ─> approval ─> revalidate ─> idempotent command ─> audit
```

- **Python FastAPI service** for forecasting, OCR/document intelligence, scoring; **NestJS** owns the agent/tool layer so every action reuses domain authz.
- Features drawn from **read replicas / feature snapshots**, never from the POS primary at peak.
- Every output stores model/prompt/tool version, inputs lineage, tenant scope, confidence, policy checks, user action (UC-390).
- Order of delivery: read-only assistant → draft recommendation → simulation → approval → typed command. No autonomous purchasing at launch (consistent with Doc 04 §13).
- Forecasts ship with a **baseline comparison** (seasonal-naive) and are hidden when data is insufficient; kill switch and rollback per model (D3307).
- OCR never posts accounting; it creates a *draft* bill for human confirmation (UC-266).

---

## 12. Delivery architecture

### 12.1 Re-cut MVP (thin walking skeleton first) **[RECOMMENDED]**
Given V-6 (132 P1 UCs), build in **vertical slices**, each shippable and fully tested:

| Slice | Contents (UC anchors) | Proves |
|---|---|---|
| **S0 Foundation** | Tenant, auth, RBAC, branch scope, audit, outbox, idempotency, migrations, CI, observability (UC-001–008, 021–035) | Tenant isolation, platform invariants |
| **S1 Catalogue + Inventory core** | Product/SKU/UOM/GST/batch (046–056), opening stock, movement ledger, FEFO (066–070, 078, 081) | Ledger + concurrency |
| **S2 Procure-to-stock** | Supplier, PO, GRN, bill, 3-way match (091–101, 104–105) | Cross-module tx |
| **S3 POS + Finance** | POS billing, GST invoice, payments, returns, shift, auto-posting, TB/P&L/BS (111–120, 127–128, 131, 176–193) | **The golden path** |
| **S4 Credit & compliance** | Udhari, receipts, allocation, ageing; licence/regulated enforcement (161–167, 207, 129) | Agro-specific rules |
| **S5 Reporting & comms** | Dashboards, registers, WhatsApp/SMS/email (223–228, 235, 241–245) | Async tier |
| **S6 Hardening** | Backup/restore, import wizard, monitoring, perf, pen-test (276–278, 280) | Release gate |
| **S7+** | Warehouse expansion, farm CRM, HR, GST returns, then AI, offline, integrations, portals | Phased P2→P5 |

Gate: Phase 2.6 formal acceptance (D2601–D2603) precedes S1–S3 (Phase 2.7). **[BASELINE]**

### 12.2 Phase vocabulary mapping

| UC phase | Documentation phase |
|---|---|
| P1 | 2.6 → 2.7 (S0–S6) |
| P2 | 2.8–2.9 (returns, ERP expansion), 3.1 (compliance) |
| P3 | 3.0 (agriculture), HR, advanced finance |
| P4 | 3.3 AI |
| P5 | 3.2 offline/edge, 3.4 integrations, 3.5 mobile |

### 12.3 Repository & pipeline
Monorepo `apps/{web,api,worker,edge,platform-console}`, `services/ai`, `packages/{contracts,authz,db,observability,testkit}`, `modules/*`, `database/migrations`, `infra`. CI gates: lint, typecheck, unit, **integration on real PostgreSQL (RLS, ledger, idempotency)**, architecture tests, contract tests, SCA/secret/container scanning, migration dry-run. Trunk-based, short-lived branches, feature flags for incomplete slices.

### 12.4 Architecture fitness functions (automated, run in CI)
1. No import crossing module `public/` boundaries.
2. Every table with `tenant_id` has RLS enabled + forced (introspection test).
3. Cross-tenant IDOR suite runs against **every** endpoint (generated from OpenAPI).
4. `Σ movements == balance` property test under concurrent load.
5. Every journal balanced; posted rows immutable (negative tests).
6. Replay test: same idempotency key N times ⇒ exactly one effect.
7. No module writes another module's schema (DB role test).

---

## 13. Deployment topology

| Profile | Shape | When |
|---|---|---|
| **Cloud pooled (default)** | CDN/WAF → API (N replicas) + workers + AI → managed PostgreSQL (primary + replica + PITR) + Redis + object storage | Launch |
| **Silo tenant** | Same stack, dedicated DB (and optionally dedicated workers) | Enterprise/contractual |
| **Hybrid branch** | Edge runtime per branch ⇄ cloud | After offline policy approved |

Environments: dev → CI → staging (production-like, sanitized data) → prod. IaC (Terraform), containers; **Docker/managed container service first, Kubernetes only on measured need**; no Kafka until outbox+BullMQ is demonstrably insufficient. **[BASELINE: TECH-023/024]**

Cloud/region **[OPEN: TECH-020]** — recommendation for owner review: choose an **India region** by default (GST/agri-data residency expectations, latency to rural users), subject to legal confirmation.

Backups: continuous WAL archiving (PITR) + daily snapshot, encrypted, cross-region copy, **restore tested monthly**. RPO/RTO targets are owner decisions **[OPEN]**; the architecture supports RPO ≈ minutes, RTO ≈ hour(s) on managed Postgres.

---

## 14. Decisions register — my recommendation vs. status

| ID | Decision | Recommendation | Status | Owner |
|---|---|---|---|---|
**Approval record (2026-11-01):** the product owner / requester (jamirmulani3356@gmail.com) approved all 14 recommendations below as the working architecture direction. Status vocabulary: **APPROVED** = direction approved, implementable. **APPROVED – PENDING QUALIFIED REVIEW** = direction approved, but a named finance / tax / legal / security reviewer must confirm before the affected capability is released or posts real data; this blueprint does not substitute for that review.

| ID | Decision | Approved direction | Status | Confirming reviewer still needed |
|---|---|---|---|---|
| ADR-A1 | Tenancy | Pooled + RLS; dedicated-DB silo option | APPROVED | Security sign-off on isolation tests |
| ADR-A2 | Identity | Keycloak OIDC, single realm, tenant claim | APPROVED | MFA/token profile + hosting (TECH-009) |
| ADR-A3 | Cloud/region | India region, managed PostgreSQL | APPROVED – PENDING QUALIFIED REVIEW | Legal (data residency), Ops (provider choice, TECH-020) |
| ADR-A4 | Finance posting mode | Synchronous in-process via PostingPort | APPROVED | Finance owner confirms posting rules |
| ADR-A5 | Stock balance | Transactional projection with atomic guard | APPROVED | — |
| ADR-A6 | UOM/precision | qty NUMERIC(18,6), base UOM + versioned conversions | APPROVED | Finance (rounding rules) |
| ADR-A7 | Negative stock | Block by default; per-site approved exception | APPROVED | Inventory lead (exception criteria) |
| ADR-A8 | Costing | Weighted average + batch layers recorded; strategy port | APPROVED – PENDING QUALIFIED REVIEW | Finance owner / accountant |
| ADR-A9 | Invoice numbering | Gapless per branch/FY series; offline blocks | APPROVED – PENDING QUALIFIED REVIEW | Qualified tax advisor (GST numbering, void/gap rules) |
| ADR-A10 | Offline allowlist | Bounded cash/UPI POS with value cap; all else online | APPROVED – PENDING QUALIFIED REVIEW | Finance + Security + legal finality |
| ADR-A11 | Messaging | Outbox + BullMQ; no broker yet | APPROVED (was BASELINE) | — |
| ADR-A12 | Module taxonomy | 16 UC modules; V2 as extensions | APPROVED | — |
| ADR-A13 | Search | `pg_trgm` first; engine on evidence | APPROVED | — |
| ADR-A14 | AI hosting & provider | Governed external LLM via gateway; PII minimisation | APPROVED – PENDING QUALIFIED REVIEW | AI lead + Legal (provider, retention, licensing) |

Slices touching an A-pending item (A8/A9 → S2–S3 posting and numbering; A10 → offline; A14 → AI) may be built behind feature flags but must not process real tenant data until the confirming reviewer signs off.

---

## 15. Risks and trade-offs

| # | Risk | L | I | Mitigation |
|---|---|---|---|---|
| R1 | Scope: 425 features, unclear semantics, ~25 overlaps | H | H | §2.4 re-map; thin slices; scope baseline D3801 |
| R2 | Cross-tenant leakage | M | Critical | RLS + composite FKs + generated IDOR suite + code-level lint |
| R3 | Stock/ledger drift | M | High | Same-tx projection, nightly reconciliation, property tests |
| R4 | Hot-row contention (numbering, popular SKU balance) | M | M | Per-branch/counter series; short transactions; consistent lock order; measure |
| R5 | Polyglot (TS + Python) complexity | M | M | Few deployables; contract tests; shared observability |
| R6 | Offline reconciliation complexity | H | High | Narrow allowlist; build last; server adjudication; legal finality decision first |
| R7 | Regulatory (GST, agri-input rules) change | H | High | Effective-dated rule registry; qualified review; jurisdiction packs |
| R8 | Single-team bus factor / over-engineering | M | M | Boring tech, managed services, ADR discipline |
| R9 | AI harm (wrong crop/pesticide advice) | M | Critical | T0–T3 tiers; expert-reviewed knowledge; human approval; kill switch |
| R10 | Performance regression from posting inside POS tx | L | M | Budgets in CI; rule caching; escape hatch to async-with-exceptions |

**Deliberate trade-offs:** modular monolith over microservices (simpler consistency, cheaper ops, risk of coupling → mitigated by enforced boundaries); synchronous posting over event-driven (correctness over throughput); pooled tenancy over isolation-by-default (cost/scale over maximum isolation → silo tier offered).

---

## 16. Immediate next steps

1. Owner approves/rejects §14 recommendations (start with A1, A4, A5, A12).
2. Run the semantic re-map and de-duplication (§2.4) — produce Traceability Matrix V1.1.
3. Resolve missing artifacts from the inventory (Doc 02, Matrix V1.1, M17–M24 specs).
4. Obtain D2601–D2603 evidence from the real `agro360-ai` repository; do not start S1 before acceptance.
5. Begin S0 (foundation) with the fitness functions in §12.4 as the exit criteria.

---

## Appendix A — Source-module → UC-module reconciliation (from matrix cross-tab)

| Feature module(s) | Lands in UC module(s) | Note |
|---|---|---|
| 01 Shop & Business, 02 Product | M01 | Product features land in a *platform* module — mismatch (V-1) |
| 03 Billing/POS | M02 | UC M02 is Identity — mismatch |
| 04 Inventory | M02/M03 | mismatch |
| 05 Purchase, 06 Customer | M03/M04 | mismatch |
| 07 Udhari, 08 Accounting, 09 Expiry/Batch | M04/M05 | mismatch |
| 10 Employee, 11 Crop | M06 | mismatch |
| 12–14 AI forecasting, Pricing, Compliance | M07 | mismatch |
| 15 Warehouse, 16 AI Assistant | M08 | mismatch |
| 17 WhatsApp, 18 AI Doc | M09/M10 | mismatch |
| 19–21 | M10/M11 | mismatch |
| 22–26 | M11–M15 | mismatch |
| Premium/Enterprise | M15/M16 | mismatch |

The "Lands in" column reflects the **numeric** anchor (SRC-n → UC-n), which is why it drifts. The correct mapping is semantic and is the V-1 remediation.

## Appendix B — Overlap pairs to merge (V1 ↔ V2)

122↔281 Quotation · 123↔282 Sales order · 127↔285 Sales return · 098↔296 GRN · 101↔297 Three-way match · 103↔298 Purchase/supplier return · 082↔299 Reservation · 087↔300 In-transit · 107↔305 Landed cost · 081↔307 Negative stock · 079↔306 Valuation method · 131↔292 Cash drawer · 128↔294 Reversal · 124↔295 Advance · 073↔315 Cycle count · 075↔302 Reorder point · 176↔352 Chart of accounts · 182↔354 Journal voucher · 178–181↔351 Auto-posting / journal engine · 187↔359 Bank reconciliation · 195↔364 Period lock · 197↔365 Reversal/audit · 274↔391 Offline POS · 276↔401 Backup · 036/029↔399 Device permissions.

## Appendix C — Quality caveats

- Use-case *titles, IDs, phases, priorities and dependencies* were analysed for all 425; acceptance-criteria text of each UC was not individually reviewed.
- No repository was inspected; nothing here asserts implementation, test results, or production readiness.
- Performance numbers are hypotheses pending D3602/D3703 evidence.
