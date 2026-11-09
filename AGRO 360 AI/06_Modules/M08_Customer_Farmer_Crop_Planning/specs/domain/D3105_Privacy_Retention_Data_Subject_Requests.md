# D3105 — Privacy, Retention & Data Subject Requests

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored privacy-by-design framework. Legal bases, retention periods and notification duties come from qualified privacy/legal reviewers (D3101). Not approved. |
| Owner / reviewers | Privacy owner (owner); Legal, Security owner, Data architect, Product owner |
| Sources | D2904, D3604, D3101, Doc 23, Doc 17; UC-147, 160, 346–347, 405 |
| Depends on | Platform data map; D3101 |
| Required before | Production launch |

## 1. Scope
Personal data inventory, purpose and lawful basis tracking, consent, minimisation, retention and deletion/anonymisation, data-subject requests (access, correction, erasure, objection, portability as applicable), vendors/subprocessors, breach handling, cross-border and residency.

## 2. Personal data inventory (initial categories; to be completed per module)
| Category | Examples | Module | Sensitivity |
|---|---|---|---|
| Identity & contact | name, phone, address, village | M08 | Personal |
| Government/KYC identifiers | ID numbers, land identifiers | M08, D3001 | Restricted |
| Financial relationship | credit limits, balances, payments | M09, M10 | Confidential |
| Employment & pay | attendance, salary, bank | M12 | Restricted |
| Location | farm/plot geo, check-in location | D3001, S01 | Personal (precision-limited) |
| Behavioural | purchase history, segments | M08, M13 | Personal |
| Communications | messages, delivery logs | M14 | Personal |
| Device & security | IP, device id, sessions | M02 | Personal |
| Partner/supplier contacts | contact persons, bank | M06, S04 | Confidential |
The inventory is a living register (field-level) owned by each module and reviewed per release.

## 3. Principles in the product
Purpose limitation (each field has purposes); minimisation (optional fields optional); consent where it is the basis, recorded with purpose, channel, text version and time; role-based access and masking; access logging for sensitive fields; encryption; no sensitive-attribute inference; analytics on aggregated/pseudonymised data with minimum cohort sizes; AI prompts exclude personal data unless essential and approved.

## 4. Retention
Retention schedule table: data class → period → trigger (document date, last activity, termination) → end action (delete, anonymise, archive) → legal source (D3101) → owner. Financial/tax records follow statutory periods; personal data without legal retention need follows the shortest justified period. Jobs enforce schedules with dry-run reports and audit; legal hold flags suspend deletion; backups age out per D3603 (deleted data may persist in backups until expiry — documented).

## 5. Data-subject request (DSR) workflow
Intake (portal, shop, support) → identity verification → classification (access/correction/erasure/objection/portability) → data location discovery via the inventory → fulfilment tasks per module (export, correct, anonymise) → legal-hold and retention check (some data cannot be erased) → response within the statutory period (configured) → audit record. Erasure = anonymisation of personal fields while preserving ledgers and invoices as required (UC-160). Requests and outcomes are tracked with SLA timers and escalation.

## 6. Vendors and cross-border
Subprocessor register (purpose, data categories, location, contract status, review date); data-processing terms; transfers outside the primary region only with approved basis; AI providers evaluated for retention, training use and location (ADR-A14).

## 7. Breach management
Detection, containment, assessment, notification decision by Legal against jurisdiction rules, communication templates, evidence preservation, lessons learned; runbook linked from D2713/D3606.

## 8. Tenant (controller/processor) roles
Roles of platform and franchise (typically franchise as controller of its customers' data, platform as processor) are a legal determination; the product supports tenant admin tools for DSR and consent, and platform-level controls for support access. Contract terms live in D3802/D3803.

## 9. API and events
POST /privacy/requests, GET /privacy/requests/{id}, tasks per module; retention job reports; events DsrReceived, DsrCompleted, RetentionApplied, CustomerAnonymized.

## 10. Tests
Consent enforcement; masking per role; DSR end-to-end with seeded data across modules; anonymisation preserves ledgers; legal hold blocks deletion; retention job dry-run vs apply; log redaction; export completeness; tenant isolation.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3105-OD-01 | Applicable privacy laws and roles (controller/processor) | Legal |
| D3105-OD-02 | Retention periods per class | Legal + Finance |
| D3105-OD-03 | DSR response times and identity verification standard | Legal + Privacy |
| D3105-OD-04 | Subprocessor list and approval process | Privacy + Security |
| D3105-OD-05 | Breach notification triggers | Legal |

## 12. Acceptance criteria
- AC-D3105-01: Inventory covers all fields in released modules.
- AC-D3105-02: Retention and DSR flows demonstrated end to end on test data.
- AC-D3105-03: Reviewer (Legal/Privacy) records decision before production data.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Framework authored |
