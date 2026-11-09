# D3002 — Farm Operations & Activity Log

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for agriculture/finance review. Applies where the franchise runs or records farm operations (own farms, contract farming, demonstrations). Not approved. |
| Owner / reviewers | Agriculture domain owner (owner); Inventory lead, Finance owner, HR lead |
| Sources | D3001, D2705, D2708, S01; UC-340, 220; Blueprint V1.0 |
| Depends on | D3001; inventory issue; finance |
| Required before | R6 |

## 1. Scope
Recording field operations (land preparation, sowing, fertilising, spraying, irrigation, weeding, harvest), labour, equipment and input usage per plot and crop cycle, with cost attribution. Optional module for tenants with farming activity or demo plots; farmers' own logs may also be captured as advisory history.

## 2. Activity model
Activity: plot, crop cycle, type, date/time, performed by (employee/contractor/farmer-reported), duration, notes, photos. Input usage lines: SKU, batch, quantity, UOM, dose basis (per acre etc.), method. Labour lines: workers, hours/days, rate. Equipment lines: asset, hours, fuel/cost. States: PLANNED → DONE → VERIFIED (supervisor) | CANCELLED.

## 3. Rules
1. Input usage from own stock issues stock through the normal inventory command (movement type per D2705, source = activity) so stock and activity never disagree; farmer-reported usage of purchased products is recorded as history only (no stock effect).
2. Regulated inputs require applicator/licence checks per D3103 and show label constraints (D3005); the system records but does not authorise unsafe use.
3. Cost attribution: material cost at issue average cost, labour from rates/payroll (S01), equipment from rates; costs roll up to crop cycle and plot; posting via PostingPort as work-in-progress or expense per tenant policy (D2708-OD).
4. Verified activities are immutable; corrections via adjustment activity.
5. Weather or soil observations may be linked but are inputs, not conclusions (D3004).

## 4. Reports
Activity log by plot/crop/season; input usage vs recommendation; cost per acre/crop; labour productivity; spray records for audit and traceability (links to D3006).

## 5. API and events
POST /agri/activities, :verify, :cancel; GET /agri/crop-cycles/{id}/costs; events ActivityRecorded, InputIssuedToField, ActivityVerified.

## 6. Security
agri.activity.record/verify; verifier ≠ recorder for cost-bearing entries above a threshold; territory scoping; photo evidence protected; audit.

## 7. Tests
Stock issue linkage and reversal; verified immutability; cost roll-up; regulated input checks; permission and territory scoping; offline capture sync (later) idempotency.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3002-OD-01 | Is farm operation recording in launch scope? | Product owner |
| D3002-OD-02 | WIP vs expense accounting for crop costs | Finance |
| D3002-OD-03 | Labour rate source (payroll vs rate card) | HR + Finance |

## 9. Acceptance criteria
- AC-D3002-01: Stock and activity records reconcile.
- AC-D3002-02: Cost roll-up matches journals.
- AC-D3002-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
