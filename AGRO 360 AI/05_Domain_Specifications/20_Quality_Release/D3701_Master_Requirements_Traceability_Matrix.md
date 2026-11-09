# D3701 — Master Requirements Traceability Matrix (Method & Governance)

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored method. The matrix data lives in workbooks; **0 of 425 rows are reviewer-approved and 0 are implementation-verified** as of 2026-11-01. |
| Owner / reviewers | QA lead / Product owner (owner); Solution architect, Domain reviewers |
| Sources | Traceability Matrix V1.1; Feature Architecture Coverage Matrix V1.0; Draft Use Cases V0.1; D2712; Audit F-01 |
| Depends on | Approved requirements baseline (D3801) |
| Required before | Every release (R0 onward) |

## 1. Purpose
One chain from a business feature to proof that it works: **Feature → Use case → Module/architecture → Specification → API/event → Data → Code → Test → Evidence → Acceptance.** The matrix prevents unbuilt, untested or duplicate requirements and shows coverage honestly.

## 2. Artefacts and what each holds
| Artefact | Content | Status |
|---|---|---|
| AGRO_360_AI_Master_Feature_to_Use_Case_Traceability_Matrix_V1.1.xlsx | 425 features ↔ use cases (many-to-many), coverage FULL/PARTIAL/GAP, overlaps, orphans | PROPOSED; reviewer columns empty |
| AGRO360_Feature_Architecture_Coverage_Matrix_V1.0.xlsx | Feature/UC → module, components, controls, release, spec source | PROPOSED |
| Draft Use Cases V0.1 | UC-G01–G20 for uncovered features | DRAFT |
| Test traceability (repository) | Requirement/AC → test ID → result | To be created from R0 |
| Evidence archive | Run logs, commit SHA, environment, results | To be created |

## 3. ID scheme
Feature: SRC-001…280, AG-281…425. Use case: UC-001…425; drafts UC-G01…G20 (become UC-426+ on approval). Module: M01–M16. Document requirement: FR-/AC-<doc>-nn. Test: prefix per D2712 (TEN-, STK-, CON-, FIN-, POS-, IDM-, PO-, GRN-, CST-, PAY-, PER-, AB-, REC-, RTN-, SRT-, CRD-). Evidence: EV-<release>-<n>. Defect: DEF-<n>. Commit: SHA.

## 4. Status model (separate fields — never collapse)
| Dimension | Values |
|---|---|
| Requirement | PROPOSED, REVIEWED, APPROVED, DEFERRED, REJECTED |
| Mapping | PROPOSED, CONFIRMED, SPLIT, MERGED, REJECTED |
| Specification | NONE, SCAFFOLD, AUTHORED, REVIEWED, APPROVED |
| Design | NONE, DRAFT, APPROVED |
| Implementation | NOT STARTED, IN PROGRESS, IMPLEMENTED (commit recorded) |
| Verification | NOT RUN, FAILED, PASSED (evidence id) |
| Acceptance | PENDING, ACCEPTED, CONDITIONAL, REJECTED |
Rule: a status may advance only with its evidence (a document alone never moves Implementation or Verification).

## 5. Required columns in the living matrix
Feature ID, UC IDs (primary/supporting), module, release, specification doc IDs, API/event IDs (D2709), tables (D2702), test IDs, evidence IDs, defects, owner, reviewer, dates, and the seven status fields above.

## 6. Review workflow for mappings
For each row the reviewer chooses Confirm / Split / Merge / Reject / Defer and records name, date and rationale. Many-to-many is expected. A feature is "semantically covered" only when every aspect of its description is covered by confirmed UCs; partial coverage creates a gap item. Draft UCs go through the same decision. Target: 100% of release-scope rows reviewed before that release's design freeze.

## 7. Coverage metrics (reported per release)
Rows in scope; % reviewed/confirmed; % with approved specification; % with design; % implemented; % verified; open gaps; open defects by severity; orphan UCs (no driving feature); overlap pairs unresolved. Current baseline (2026-11-01): 425 features + 20 drafts assigned to owning modules and releases; 132 FULL / 113 PARTIAL / 35 GAP against the approved V1 baseline; 45 V1↔V2 overlap pairs; 86 V1 UCs without a driving feature; 0 reviewed; 0 verified.

## 8. Maintenance rules
Owned by QA lead; updated in the same pull request that changes code or a specification; CI check fails if a test references an unknown requirement or a merged feature lacks a mapping; change control: any scope change (add/defer/split) records reason and approver; baselines tagged per release; the matrix of record is in the repository, spreadsheets are exports.

## 9. Reports for decision makers
Release readiness view (per module: scope vs done vs verified); gap report; orphan/overlap report; risk view (HIGH-risk rows not yet verified); audit trail of status changes.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3701-OD-01 | Tool of record (repository files vs issue tracker vs ALM tool) | Engineering lead |
| D3701-OD-02 | Reviewer assignment per module | Product owner |
| D3701-OD-03 | Coverage threshold to enter design freeze | Product + QA |

## 11. Acceptance criteria
- AC-D3701-01: Every release-scope feature has a reviewed mapping, a specification and test IDs before build.
- AC-D3701-02: No row shows Verified without evidence IDs.
- AC-D3701-03: CI traceability checks run on every pull request.
- AC-D3701-04: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Method and governance authored |
