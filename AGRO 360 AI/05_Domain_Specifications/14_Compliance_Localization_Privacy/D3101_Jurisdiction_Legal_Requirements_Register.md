# D3101 — Jurisdiction & Legal Requirements Register

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored register **structure and process**. It deliberately contains no statements of law. Entries must be filled and verified by qualified legal/tax/regulatory reviewers. Not approved. |
| Owner / reviewers | Compliance owner (owner); Legal counsel, Tax advisor, Agri-regulatory expert, Privacy owner |
| Sources | D3102, D3103, D3105; Audit F-07; Open decisions (market/legal) |
| Depends on | Market decisions; qualified legal/tax review |
| Required before | Launch in any jurisdiction |

## 1. Purpose
A single, reviewed list of legal and regulatory obligations that affect the product, per launch jurisdiction, each with an accountable owner, source and review date — so product rules (tax, invoices, restricted sales, privacy, retention, labour) are traceable to a verified requirement rather than to assumption.

## 2. Jurisdiction scope
Initial scope is **to be decided by the owner** (country/states). Each jurisdiction gets its own section; nothing is inherited silently from another. Until a jurisdiction is activated, its features stay disabled by configuration.

## 3. Register entry fields
| Field | Meaning |
|---|---|
| Req ID | `LR-<juris>-<area>-<n>` |
| Area | Tax, e-invoicing, invoicing/numbering, record retention, agri-input licensing, pesticide/fertilizer/seed regulation, weights and measures, labour/payroll, privacy, consumer protection, payments, electronic signatures, data residency |
| Obligation | Plain statement written by the qualified reviewer |
| Source | Statute/rule/notification reference and URL or document |
| Applies to | Product areas and use cases affected (UC IDs), user roles, thresholds |
| Effective from / to | Dates; supersession links |
| Owner | Named accountable person (internal or external adviser) |
| Product impact | Rules/config/documents in the system that implement it (D-IDs, rule IDs) |
| Evidence | Opinion/memo, review record |
| Review cycle | Frequency and next review date |
| Status | IDENTIFIED → UNDER REVIEW → CONFIRMED → IMPLEMENTED → VERIFIED → SUPERSEDED |

## 4. Process
1. Discovery workshop per jurisdiction produces candidate areas (§3 list).
2. Qualified reviewers write/verify entries; engineering never interprets law.
3. Product impact mapping creates or updates rules in the rule registry (effective-dated) and traces them in D3701.
4. Change monitoring: reviewers subscribe to official change sources; a change creates a new entry version and a task to update rules; affected releases are flagged.
5. Release gate: no jurisdiction release without all HIGH-impact entries CONFIRMED and mapped, and sign-off by the named owner.

## 5. Mapping to the product (areas to be covered)
| Area | Product components |
|---|---|
| Tax rates, place of supply, exemptions | Tax rules (M11), D2706, D3102 |
| Invoice content, numbering, credit/debit notes, e-invoicing | D3102, D2708 |
| Retention periods for financial/tax/personal records | D3105, Doc 17, D3803 |
| Restricted sales, licences, label rules, registers | D3103, UC-037, 129, 207–212 |
| Weights/measures and scale calibration | D3404, UC-G15 |
| Payroll statutory items | S01 |
| Consent and data-subject rights | D3105, D2904 |
| Payment regulations | D2707, D3402 |

## 6. Responsibility and independence
The product team may draft questions and summaries; interpretation, applicability and sign-off belong to qualified reviewers. The system displays "rule as configured by your administrator" where appropriate and never states legal compliance on its own.

## 7. Reporting
Dashboard of entries by status and jurisdiction, overdue reviews, entries without product mapping, rules without a legal source (must be zero for HIGH-impact rules).

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3101-OD-01 | Launch jurisdictions and sequence | Product owner |
| D3101-OD-02 | Engagement of tax, legal and agri-regulatory advisers | Product owner |
| D3101-OD-03 | Review cadence and change-monitoring sources | Compliance owner |

## 9. Acceptance criteria
- AC-D3101-01: Each activated jurisdiction has CONFIRMED entries for all areas in §3 that apply, with named owners.
- AC-D3101-02: Every tax, restriction and retention rule in the system links to a register entry.
- AC-D3101-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Structure and process authored |
