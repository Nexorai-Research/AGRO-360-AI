# D3102 — Tax, Invoice & Fiscal Documents

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored design for a **configurable, effective-dated tax and fiscal-document engine**. Contains no statutory rates or legal conclusions; those come from D3101 and a qualified tax advisor. Not approved. |
| Owner / reviewers | Finance owner / Tax product owner (owner); Tax advisor, Solution architect, Compliance owner |
| Sources | D2706, D2708, S03, D3101; UC-041–042, 053, 118–119, 137–138, 201–206 |
| Depends on | D3101; D2706; D2708 |
| Required before | Release in a jurisdiction (R3 for the first one) |

## 1. Scope
Tax configuration and calculation, invoice and note document types and content, numbering series, rounding, place of supply logic hooks, e-invoice/e-way adapters (later), retention and reprint, tax data capture for returns (S03).

## 2. Tax model
| Concept | Definition |
|---|---|
| Tax class | Assigned to SKU (via HSN/commodity code mapping) — product master |
| Tax rule | Effective-dated rule: jurisdiction, tax class, party types/states, thresholds, components (e.g., central/state/integrated/other), rates, exemptions, rounding, reverse-charge flag, rule version and legal source id (D3101) |
| Tax component | Named amount on a line (type, rate, base, amount) |
| Tax transaction | One row per taxable line of any posted document, stores rule version used |
Engine contract (`TaxCalculator`): input (lines, supplier/customer jurisdiction data, date, document type) → output (per-line components, totals, document type decision, warnings). Deterministic, no side effects, fully versioned; calculation results are stored on the document, never recalculated retroactively.

## 3. Document types and content
Tax invoice, bill of supply, credit note, debit note, delivery challan (non-tax), receipt voucher/advance receipt, purchase bill (inbound), export/other types only when a jurisdiction requires them. Mandatory content per document type is a **configuration template owned by the tax advisor** (D3101 entries): supplier/customer identifiers, addresses, document number/date, line details (description, code, quantity, unit, rate, discount, taxable value, tax breakdown), totals, rounding, amount in words, place of supply, signature/QR as required.
Templates render PDF and thermal formats in selected languages; reprints are marked duplicate/copy per rule and logged.

## 4. Numbering
Series per legal entity/branch/document type/financial year with prefix patterns; allocated in the commit transaction; gapless by design; cancelled numbers retained; no manual number edits; offline blocks allocated per device (D3204); series changes effective-dated and audited. Gap/void/cancel policy per jurisdiction (open decision ADR-A9).

## 5. Rounding
Configurable level (line or invoice) and method; difference posted to rounding account; invoice shows rounding line; tests with worked examples signed by the tax advisor.

## 6. Credit/debit notes
Reference the original document; reason codes; reverse tax at the original rules and rates where required; own series; time limits and rules per jurisdiction; link to returns (D2801) and supplier returns (D2802).

## 7. E-invoicing and e-way (adapters, later)
`FiscalGateway` interface: submit(document) → acknowledgement/identifier/QR, status, cancel; idempotent by document id; retry and unknown-outcome handling like payments; sandbox/production credentials in vault; failure keeps the document in a PENDING_FISCAL state with clear rules about whether it can be issued; no adapter is promised until official access, terms and credentials are verified.

## 8. Tax data for returns
Tax transactions feed the return data sets and ITC register (S03); reconciliation of tax accounts to the data set; amendments recorded as new rows.

## 9. Retention and access
Fiscal documents retained for the period set in D3101; immutable after finalisation; read access for auditor; export formats on request; retention in archive tier after year close.

## 10. Tests
Rule effective-date boundaries; place-of-supply cases supplied by the advisor; exempt/mixed baskets; rounding; credit note reversal at original rule; numbering gapless under concurrency; template field completeness check against the configured mandatory list; reprint marking; adapter failure paths.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3102-OD-01 | Launch jurisdiction rules and rate source | Tax advisor |
| D3102-OD-02 | Mandatory invoice fields per document type | Tax advisor |
| D3102-OD-03 | Numbering gap/void/cancel policy | Tax advisor + Finance |
| D3102-OD-04 | E-invoice/e-way applicability and timing | Tax advisor + Product |
| D3102-OD-05 | Retention periods | Legal |

## 12. Acceptance criteria
- AC-D3102-01: All tax logic is data-driven and effective-dated; no hard-coded rates.
- AC-D3102-02: Worked examples signed by the tax advisor pass.
- AC-D3102-03: Reviewer records decision; no real invoicing before advisor sign-off.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Engine design authored |
