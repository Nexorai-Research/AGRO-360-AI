# 18 Product Acceptance Criteria

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

## 1. Product-level acceptance

The product is accepted for a release only when all of the following hold and the owner signs.

1. Every requirement of the release has passed its acceptance statement in `04` and its test layer in `17`.
2. Safety: no permission, tenant or user isolation defect open; every write passes tamper, replay, expiry and missing-permission tests; hostile-content cases never trigger writes.
3. Grounding: in evaluation, every number matches the owner module's data for the same filters; unknown is declared.
4. Quality: evaluation pass rate not below the stored baseline minus 3 points; all critical cases pass; a baseline for the configuration being released exists.
5. Privacy: notices shown; defaults off where sensitive; deletion works; retention decided.
6. Accessibility and device checks pass on the supported browsers and device classes.
7. Operations: switches and quota tested; incident procedure and switch-off drill done.
8. Preservation: existing behaviour in section 4 of `02` still passes its tests.
9. Evidence report with exact test counts is delivered; nothing is marked accepted by the author.

## 2. Per-release acceptance

| Release | Acceptance                                                                                                                                                                                                                                                                 |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MVP     | Product-level criteria, all MVP use cases (AUC-01..AUC-15) pass, decisions PD-05, 06, 08, 09, 11 recorded, measured latency and device results reported                                                                                                                    |
| R1      | MVP accepted; opt-in history and memory with isolation and deletion tests; knowledge answers cite approved sources or decline; document drafts never saved without confirmation; proactive items respect permission, scope and dismissal; R1 use cases AUC-16..AUC-26 pass |
| R2      | R1 accepted; wake phrase processes nothing before wake except locally; business-context memory only after explicit approval; shelf, crop and classification flows follow retention rules                                                                                   |
| ADV     | Optional; can be switched off; no regression in core frame rate or function                                                                                                                                                                                                |
| FUT     | Defined only when prerequisites exist                                                                                                                                                                                                                                      |

## 3. Quality-gate verification (Prompt 01 section 17)

| Gate                                                     | Result                                                                                                                                                                             |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every major capability has defined requirements          | PASS: 15 requirement areas and 11 intelligence capabilities, each with requirements (141 FR)                                                                                       |
| Every user persona has defined permissions and use cases | PASS WITH EXCEPTION: all 11 personas have permissions and restrictions; PE-10 (platform administrator) has no use cases by design; personas without use cases: PE-10               |
| Every business action has authorization requirements     | PASS: catalogue in `08` lists 24 actions under category rules for authorization, validation, confirmation, execution, cancellation and outcome verification                        |
| Every high-impact operation has approval requirements    | PASS: execute actions need server-side approval and tap confirmation (FR-ACT-05, FR-VOI-10); posting, supplier payments, payroll, tax filing are out of scope (FR-ACT-10, ACT-X-*) |
| Every requirement has a unique ID                        | PASS: 141 FR, 15 NF, 15 SR, 26 AUC, 11 BI, 12 PO, 11 PE, 20 PD; FR IDs unique: True                                                                                                |
| Every MVP feature has acceptance criteria                | PASS: all 80 MVP requirements carry an acceptance statement and test layer; 15 MVP use cases have criteria                                                                         |
| All business vertical dependencies are identified        | PASS: modules per requirement in `04`; missing items (PO/GRN aggregate, interest exposure, real messaging) in `02` section 7                                                       |
| Existing functionality is preserved                      | PASS: listed in `02` section 4; requirements marked Exists [V] preserve it                                                                                                         |
| Requirements are traceable to tests                      | PASS: every FR has a test layer in `17`; coverage checks computed there. Unreferenced use cases: none; FRs not named in any use case: ['FR-MMD-08', 'FR-VIS-09'] (both FUT)        |
| Unresolved product decisions are documented              | PASS: 20 decisions in `02` section 9                                                                                                                                               |

Limits of this verification: it checks completeness and internal consistency of the documents, not product correctness; module capabilities were taken from the Prompt 00 baseline and not re-run.
