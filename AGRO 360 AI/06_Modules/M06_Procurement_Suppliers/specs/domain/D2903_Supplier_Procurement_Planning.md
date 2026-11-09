# D2903 — Supplier & Procurement Planning

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for procurement review. Planning outputs are advisory. Not approved. |
| Owner / reviewers | Procurement lead (owner); Inventory lead, Finance owner, AI lead |
| Sources | D2703, D2804, D2901; UC-075–076, 093–097, 108–109, 253, 301–304, UC-G04/G05 |
| Depends on | D2703; D2804; D2901 |
| Required before | R5 |

## 1. Scope
Supplier terms and performance, lead-time history, reorder points, safety stock, order quantity rules, purchase suggestions, requisitions, budget controls, RFQ-based buying.

## 2. Supplier terms
Per supplier and optionally per SKU: price list with validity, minimum order quantity, pack multiples, payment terms, lead time (stated and observed), schemes/claims, return policy, preferred flag. Performance metrics: on-time-in-full %, lead-time variance, price variance, rejection rate, claim aging; computed from GRN/bill data, rated by transparent formula; never auto-blocks a supplier.

## 3. Planning parameters (per SKU × warehouse)
Reorder point, safety stock, max stock, review period, order multiple, preferred supplier(s), seasonal profile reference. Defaults by category; exceptions by SKU. Parameters are versioned; changes audited.

## 4. Calculations (deterministic baseline)
- Demand rate: trailing sales average adjusted for seasonality factor from the seasonal plan (D3001, UC-143) and known events (UC-G01).
- Reorder point = demand during lead time + safety stock; safety stock from service level and demand variability (method documented, parameters configurable).
- Suggested quantity = target level − (on hand + on order − reserved), rounded to order multiples and MOQ, capped by budget and storage capacity.
- Each suggestion shows inputs (demand, lead time, stock, open POs) and the rule used (explainable).
Statistical or ML forecasts (UC-251) may feed demand later but must beat the baseline in evaluation (D3306) and are labelled advisory.

## 5. Suggestion workflow
Daily/weekly job → suggestions list per branch → buyer reviews, edits, merges by supplier → creates requisition or PO draft → normal approval (D2703). Dismissed suggestions record reason (used to tune parameters). A suggestion never creates a committed PO automatically.

## 6. Budget control
Purchase budget by period/category/branch; suggestions and POs show remaining budget; overrun needs approval; seasonal working-capital view uses cash-flow data (S03).

## 7. RFQ integration
Suggested lines can start an RFQ (UC-G04); award creates draft POs; supplier performance and landed cost feed comparison (UC-G05).

## 8. API, events, security
GET /procurement/suggestions; POST /procurement/suggestions/{id}:convert|dismiss; PUT /procurement/planning-parameters; events SuggestionGenerated, SuggestionConverted. Permissions: purchase.plan, purchase.budget.manage. Tenant scoped; read replica used for calculations.

## 9. Tests
Reorder/safety formulas against worked examples; MOQ/multiple rounding; budget caps; dismissal feedback; seasonality adjustment; idempotent job re-run; no auto-commit; explainability fields present.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2903-OD-01 | Service-level targets and safety-stock method | Procurement + Finance |
| D2903-OD-02 | Demand window and seasonality source | Product + AI lead |
| D2903-OD-03 | Budget granularity | Finance |

## 11. Acceptance criteria
- AC-D2903-01: Suggestions reproducible from stored inputs.
- AC-D2903-02: Baseline vs any ML forecast comparison recorded before ML is used.
- AC-D2903-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
