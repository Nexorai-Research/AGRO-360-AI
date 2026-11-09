# Document 02 — Requirements Gap & Conflict Analysis

Version 1.0 DRAFT | 1 November 2026 | Prepared by Claude for Product Owner review
Status: Recreates the Doc 02 listed in the 28-document audit but absent from the folder. Based only on analysis done in this working session; not an independent assurance review.

## 1. Evidence base and limits
Analysed: Traceability Matrix V1.0 (425 feature rows), all 425 use-case titles/phases/priorities/dependencies, the 83 completion-pack files, the 28-document set (titles, headers, audit report), roadmap and gap analysis.
Not done: line-by-line review of every use-case acceptance criterion; repository inspection; legal, tax or domain-expert review.

## 2. Findings (verified)

| ID | Severity | Finding | Evidence | Resolution |
|---|---|---|---|---|
| F-01 | Critical | Feature↔UC links were numeric coincidences | 270 of 280 SRC↔UC pairs share no title words | Semantic re-map done in Matrix V1.1 (proposed, unreviewed) |
| F-02 | Critical | 83 completion-pack documents are templates | Avg 81% of lines are boilerplate shared by ≥40 docs; ~25 topic-specific lines each | Author real content in release order (Architecture V2 §9) |
| F-03 | High | Three module taxonomies (26 feature modules, M01–M16, M17–M24) | Matrix cross-tab | ADR-A12: use 16 modules; fold V2 in |
| F-04 | High | 45 overlapping V1↔V2 use-case pairs (43 V2 UCs) | Matrix V1.1 "V1-V2 Overlaps" | Merge as extensions of V1 UC |
| F-05 | High | MVP too large: 132 P1 UCs (121 P1+Must) | Matrix | Re-cut into releases R0–R4 |
| F-06 | High | 145 V2 UCs have no real phase, priority or dependencies | All "Draft assignment — verify" | Architect-proposed releases in Coverage Matrix |
| F-07 | Medium | 35 features had no V1 use case; 23 still none with V2 | Matrix V1.1 | 20 draft UCs written (UC-G01–G20) |
| F-08 | Medium | 86 V1 UCs have no driving feature, including P1 Must plumbing (CoA, vouchers, numbering, opening stock) | Matrix V1.1 UC Reverse View | Requirement owner confirms; keep as platform requirements |
| F-09 | Medium | 2 phase-order violations: UC-033 (P1) needs UC-279 (P2); UC-037 (P1) needs UC-246 (P2) | Dependency check | Pull dependency into P1 or relax |
| F-10 | Medium | Two phase vocabularies (P1–P5 vs documentation phases 2.x–3.x) | Roadmap vs catalogue | Mapping in Blueprint §12.2 |
| F-11 | Medium | Terminology drift: Franchise / Tenant / Shop / Branch | Use cases vs architecture | Franchise = Tenant; Shop = Branch |
| F-12 | Medium | Duplicate documents: Doc 08 (2 files), Doc 19 (2 files) | Folder inventory | Owner chooses canonical |
| F-13 | Medium | Missing artifacts: this Doc 02, Matrix V1.1 (original), M17–M24 refined specs | Folder inventory | Doc 02 and Matrix V1.1 recreated; M17–M24 still generic |
| F-14 | Low | Pack README said 81 entries; actual 83 | README vs roadmap | Fixed |
| F-15 | Medium | No domain document for HR/payroll, sales documents/delivery/promotions, GST returns/financial close, partner portals | Keyword scan of 83 pack docs + 28-set | S01–S04 created |
| F-16 | Medium | Offline scheduled last (UC-274, P5) but architecture treats it as first-class | Catalogue vs Doc 04 | Design seams in R0; build in R8 |
| F-17 | High | Seven policy decisions block posting semantics (costing, numbering, tax, UOM, negative stock, payment, offline finality) | Open decisions file | ADR-A6–A10 decided or pending qualified review |

## 3. Conflicts between documents
| # | Conflict | Resolution proposal |
|---|---|---|
| C-1 | Phase 2.4 V1 (Java/Spring) vs V2.0 (NestJS + Python) | V2.0 supersedes V1 (stated in V2.0) |
| C-2 | Doc 04 "React/PWA" vs Phase 2.4 adds Flutter mobile | Keep PWA for web, Flutter for field mobile; define mobile scope in D3504 |
| C-3 | Edge store: SQLite "acceptable after tests" (Doc 04) vs "encrypted SQLite" direction (2.4) | Treat as proposal; prove encryption, WAL and recovery before adoption |
| C-4 | Quotation/order/return/GRN/journal appear in both V1 and V2 sets | Merge (F-04) |
| C-5 | Audit says "425 anchors"; matrix README says V1.1 workbook; folder has V1.0 | V1.1 regenerated |

## 4. Requirement-level gaps carried to owners
See Matrix V1.1 sheets "Gaps & Partials" (113 partial, 35 gap) and the Draft Use Cases V0.1 document.

## 5. Decisions needed (consolidated)
Platform: cloud/region, identity MFA/token profile, object storage, orchestrator, SLO/RPO/RTO. Transaction: costing, invoice numbering, tax, payment provider. Market/legal: launch jurisdictions, regulated-product rules, retention. Offline: finality. AI: provider, thresholds, incident owner. New: map provider, device models, workflow runtime, portal identity, payroll scope (ADR-B2–B6). Status per decision: Coverage Matrix workbook, sheet "ADR Register".

## 6. Review record
| Role | Name | Decision | Date |
|---|---|---|---|
| Product owner | | | |
| Solution architect | | | |
