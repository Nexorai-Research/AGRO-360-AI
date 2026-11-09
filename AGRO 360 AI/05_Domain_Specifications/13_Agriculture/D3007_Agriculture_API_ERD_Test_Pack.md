# D3007 — Agriculture API / ERD / Test Pack

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored contract/data/test summary for the agriculture wave (R6–R7). Machine-readable files generated at implementation. |
| Owner / reviewers | Solution architect (owner); Agronomy lead, QA lead, Compliance owner |
| Sources | D3001–D3006; D2702, D2709, D2712 |
| Depends on | D3001–D3006 |
| Required before | Agriculture phase exit |

## 1. Entities (additions to D2702)
| Table | Key columns |
|---|---|
| agri.farm, agri.plot | farm: customer_id, village_id, area, unit, ownership; plot: farm_id, area, identifier (encrypted), geo (optional, precision-limited) |
| agri.crop, agri.variety, agri.season, agri.stage_def | reference data with source/reviewer/valid dates |
| agri.crop_cycle, agri.crop_plan | cycle: plot, crop, variety, season, dates, status; plan: farmer, season, lines |
| agri.activity, agri.activity_input, agri.activity_labour | per D3002 |
| agri.knowledge_item, agri.knowledge_applicability | per D3003 with status and reviewer |
| agri.observation, agri.soil_report | per D3004 with quality and licence tag |
| agri.recommendation, agri.application_record | per D3005; immutable after PRESENTED |
| agri.harvest_lot, agri.procurement, agri.settlement, agri.trace_link | per D3006 |
Conventions per D2702.

## 2. Endpoints
Farm and crop (D3001), activities (D3002), knowledge (D3003), observations (D3004), recommendations/applications (D3005), harvest/procurement/traceability (D3006) as listed in each document; standards per D2709.

## 3. Lifecycles
Crop cycle: PLANNED → SOWN → GROWING → HARVESTED | ABANDONED. Activity: PLANNED → DONE → VERIFIED | CANCELLED. Knowledge item: DRAFT → IN_REVIEW → PUBLISHED → RETIRED. Recommendation: DRAFT → REVIEWED → PRESENTED → ACCEPTED/DECLINED → APPLIED. Procurement: DRAFT → WEIGHED → GRADED → APPROVED → SETTLED.

## 4. Safety controls (cross-cutting tests)
| ID | Scenario |
|---|---|
| AGR-S01 | No recommendation without an applicable, published, in-date knowledge item |
| AGR-S02 | Regulated/restricted products blocked for ineligible users |
| AGR-S03 | Label constraints and safety notes always shown with a product suggestion |
| AGR-S04 | Photo-diagnosis output never auto-confirmed |
| AGR-S05 | Retired knowledge disappears from retrieval and flags dependent recommendations |
| AGR-S06 | Kill switch disables a rule/template immediately |
| AGR-S07 | Location and land identifiers masked and consent-gated |

## 5. E2E scenarios
Register farmer → farm/plot → crop plan → purchase inputs (sale with compliance gate) → record application → harvest lot → farmer procurement and settlement → forward/backward traceability → recall impact.

## 6. Regression and security
Phase 2.7/2.8/2.9 suites stay green; generated authz and cross-tenant tests for all endpoints; territory-scope tests for field officers.

## 7. Open decisions
Inherited from D3001–D3006.

## 8. Acceptance criteria
- AC-D3007-01: Schemas and contract tests exist for each endpoint/event.
- AC-D3007-02: Safety-control tests AGR-S01–S07 pass with archived evidence.
- AC-D3007-03: Reviewer records decision; safety reviewer sign-off before farmer-facing release.

## 9. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
