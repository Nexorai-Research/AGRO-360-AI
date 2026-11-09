# D3704 — Data Migration & Customer Onboarding Runbook

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored runbook. Source system formats are unknown until samples are obtained. Not approved. |
| Owner / reviewers | Onboarding/implementation lead (owner); Finance owner, Support lead, Data architect, Customer success |
| Sources | Doc 24; D3608, D2702, D2705, D2708; UC-061, 066, 153, 277 |
| Depends on | Data model; D3608; source samples |
| Required before | Customer onboarding (R4 pilot) |

## 1. Onboarding phases
1. **Discovery:** shops, branches, products, current tools (paper, Excel, desktop software, the reference single-shop system), volumes, jurisdiction, licences, taxes, users, hardware, connectivity, goals. Output: scope and migration plan; signed data-ownership statement (D3803).
2. **Setup:** provision tenant (D3607), configure branches, warehouses, series, tax, payment modes, templates, users/roles; train admins.
3. **Data preparation:** extract, clean, map, validate (below).
4. **Dry runs:** load into a staging copy; review with the customer; repeat until clean.
5. **Cutover:** freeze old system, final extract, load, reconcile, go live.
6. **Hypercare:** daily check-ins, issue triage, adoption coaching, first month-end support.
7. **Handover:** to support (D3705) with success review.

## 2. Migration scope and order
Reference data first: units, categories, brands, products/SKUs, price lists, suppliers, customers/farmers, licences; then opening balances: stock by warehouse/SKU/batch (qty, expiry, cost), customer receivables and supplier payables by document or summary, cash/bank balances, chart of accounts opening journal; optionally history (sales/purchase documents) as read-only archive or summarised — default is **opening balances only**, history as scanned/exported archive unless the customer needs analytics (decision).

## 3. Mapping and templates
Provide import templates (CSV/Excel) with required columns, data types, allowed values, examples, and validation rules (UC-061/153/277); per-source mapping sheets (field → target, transformations, defaults); code lists (units, categories, tax classes) agreed up front; duplicate handling rules (SKU code/barcode, customer phone); data-quality scorecard before load (completeness, duplicates, invalid values).

## 4. Validation rules (examples)
SKU codes unique; UOM known and convertible; batch/expiry present for tracked SKUs; expiry not in the past (or flagged); negative quantities rejected; prices > 0; GST/tax identifiers format-checked (format only, not legal validity); customer phone normalised; receivable totals equal statements; stock value total equals the customer's reference total within tolerance; opening journal balanced.

## 5. Load mechanics
Resumable batches, idempotent keys, row-level error reports, dry-run mode, no partial silent skips, load logs with counts; opening stock via OPENING movements (approval required); opening balances through a dedicated opening journal in the correct period; imports are tenant-scoped, rate-limited, audited; rollback = remove a tenant's loaded data only in a not-yet-live tenant (before cutover) via supported tooling; after go-live corrections are normal documents.

## 6. Reconciliation and sign-off
Checklist: product counts, stock quantity and value by warehouse (sample physical count), receivables/payables by party, cash/bank, opening trial balance; differences resolved or documented; customer owner signs the migration acceptance; evidence archived.

## 7. Cutover plan
Timeline (T-7 days: freeze list of master changes; T-1: final training; T0: stop old system, final extract, load, reconcile; first sales monitored; paper fallback available); rollback decision point with criteria and time-box (return to old system if reconciliation fails before first live transaction); roles (implementation lead, customer owner, support, engineering on-call).

## 8. Training and adoption
Role-based training (D3707), practice tenant/sandbox, quick reference cards in local languages, shadow support during first days, success metrics (bills/day, stock counts, adoption by role).

## 9. Risks and controls
Dirty data, missing batch/expiry, inaccurate stock, parallel running confusion, staff resistance, connectivity, hardware; controls: early sampling, physical count before opening stock, phased branch rollout, clear freeze rules, hypercare.

## 10. Tests
Import templates tested with edge cases; large file performance; error report usability; opening balance posting and reconciliation; idempotent re-run; rollback in pre-live; permission and tenant isolation; dry-run vs final equality.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3704-OD-01 | History migration policy | Product + Finance |
| D3704-OD-02 | Implementation fees and responsibilities (customer vs vendor) | Commercial |
| D3704-OD-03 | Supported source formats | Product |
| D3704-OD-04 | Physical stock count requirement before opening | Inventory + Customer |

## 12. Acceptance criteria
- AC-D3704-01: A pilot customer is migrated with reconciled opening balances and signed acceptance.
- AC-D3704-02: Import tooling meets §5 behaviours in tests.
- AC-D3704-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
