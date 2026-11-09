# D3103 — Agri-Input Regulatory Compliance

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored control framework. Rules themselves (which products need which licence, limits, forms, registers) are defined by qualified reviewers in D3101 and loaded as data. Not approved. |
| Owner / reviewers | Compliance owner (owner); Agri-regulatory expert, Legal, Product owner, Security owner |
| Sources | D3101, D2706, D2901; UC-037, 063–064, 129–130, 207–212, 316–335 |
| Depends on | D3101; legal/domain review |
| Required before | Release of any regulated product sale |

## 1. Scope
Licence and registration records, regulated and restricted product handling, sale-time validation, registers and statutory records, recall and quarantine, evidence retention, inspection exports, regulatory document expiry, subsidised product handling, regulation change workflow.

## 2. Data model
| Entity | Key fields |
|---|---|
| Licence | type, number (masked), holder (legal entity/branch), issuing authority, valid from/to, scope (product classes, premises), documents, status |
| Product registration | SKU/manufacturer, registration number, valid dates, document, status |
| Regulated attribute set | class (e.g., restricted ingredient, controlled item), limits, label requirements, handling flags |
| Rule (effective-dated) | id, version, jurisdiction, condition, outcome (ALLOW / BLOCK / REQUIRE_APPROVAL / REQUIRE_DOCUMENT), legal source id (D3101) |
| Register entry | sale/stock register lines by product class with required fields |
| Compliance evidence | documents, approvals, inspection results, linked to events |
| Recall case | scope (batches), reason, actions, communication, status |

## 2a. Decision record
Every evaluation stores: inputs (SKU, batch, customer, quantity, branch, date), rule ids and versions, outcome, reasons, evidence references, overrider (if any) and reason.

## 3. Rules and flows
1. **Sale-time check** (`RestrictionEvaluator`): at POS/invoice finalise and order confirmation; considers branch licence validity and scope, product registration, batch status, customer eligibility/documents, quantity limits, subsidy conditions. Outcomes: allow; block with reason; require approval; require document capture.
2. Expired or suspended licence blocks sale of the affected classes immediately; renewal reminders at configurable lead times.
3. Override: only by role with permission, reason mandatory, optional second approval, always audited; some rule outcomes are non-overridable (configurable).
4. **Registers** are generated views from transactions (not retyped) with required columns defined per jurisdiction; locked on period close; export in required format (set in D3101 entries).
5. **Recall**: notice → identify affected batches (traceability, UC-324) → quarantine stock (D2705) → list sold quantities and customers (permission-limited) → notify via approved templates → track returns/claims (D2802) → close with evidence pack (UC-335).
6. **Document expiry**: licences, registrations, SDS, certificates have expiry alerts and block rules where required.
7. **Subsidised products**: configuration for eligibility and recording requirements; sale records capture mandated fields; no assumptions on schemes until D3101 entry exists.
8. **Regulation updates**: change request → reviewer assessment → rule version draft → test with sample cases → effective-dated activation → audit trail; rules cannot be edited in place.
9. Evidence retention per D3101; legal hold prevents deletion.

## 4. Roles
Compliance officer (rules/evidence), Branch manager (overrides within policy), Cashier (sees outcome and reason only), Auditor (read-only registers and evidence).

## 5. API and events
POST /compliance/evaluate; CRUD licences/registrations/rules; GET /compliance/registers/{type}?period=; POST /compliance/recalls, :quarantine|notify|close; events RestrictionEvaluated, LicenceExpiring, RecallOpened, RecallClosed.

## 6. Security and audit
Rule changes need maker-checker and are versioned; evidence protected files; evaluation records immutable; export audited.

## 7. Tests
Licence validity boundaries; scope matching; override flows and audit; non-overridable outcomes; register totals equal sales/stock data; recall end-to-end on seeded batches; rule effective-date switching; expiry alerts; tenant isolation.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3103-OD-01 | Regulated classes and rules per jurisdiction | Agri-regulatory expert (via D3101) |
| D3103-OD-02 | Non-overridable outcomes list | Compliance owner |
| D3103-OD-03 | Register formats and filing responsibilities | Legal |
| D3103-OD-04 | Customer document requirements for restricted sales | Compliance + Legal |

## 9. Acceptance criteria
- AC-D3103-01: Every rule links to a confirmed D3101 entry.
- AC-D3103-02: Sale-time evaluation covered by tests with expert-supplied cases.
- AC-D3103-03: Reviewer records decision; no regulated product sale before expert sign-off.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Control framework authored |
