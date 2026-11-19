# Implementation Master Plan

Status: **PLANNING DOCUMENT, Prompt 08. Documentation only: no application source, schema, migration, dependency, CI workflow, configuration or existing document was changed by this phase.** Scope: AGRO 360 AI Intelligent Business Assistant only; the three products excluded by Prompt 03 section 2 are outside every work package. No technology, provider or model is selected; unresolved items are recorded as decision dependencies. Baseline: AST-BL-001 v1.0.0 (`governance/`). Index: [IMPLEMENTATION_MASTER_PLAN.md](IMPLEMENTATION_MASTER_PLAN.md).

## 1. Baseline entry gate (verified from the actual documents)

| Check                                          | Result                                                                                   | Evidence                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------- |
| Prompt 06 final status                         | **B. ARCHITECTURE FOUNDATION ACCEPTED WITH CONDITIONS** (verified in the report text)    | `validation/18`, `validation/README.md`     |
| Prompt 07 final freeze status                  | **B. BASELINE FROZEN, IMPLEMENTATION READY WITH CONDITIONS** (verified in two documents) | `governance/01`, `governance/13`            |
| Baseline integrity                             | 139 frozen files re-hashed now: drift **0**                                              | `governance/baseline-manifest.json`         |
| Conditions and unresolved decisions documented | Yes                                                                                      | `governance/01` section 3, `03`, `05`, `13` |
| Prompt 07 status BLOCKED?                      | No, so planning proceeds                                                                 | rule of Prompt 08 section 2                 |

Because the status is "ready with conditions", this plan contains **only work packages that do not violate an open condition**; packages that depend on an open condition are included as BLOCKED, REQUIRES APPROVAL or DEFERRED with the named dependency and are not planned in detail. Conversational statements were not used as evidence.

## 2. Plan summary

| Item                                     | Value                                                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Work packages                            | 41                                                                                                              |
| Stages                                   | 8 (foundation prerequisites to production readiness)                                                            |
| Modules covered                          | 18 of 18                                                                                                        |
| Ready now or after package prerequisites | 23 (READY 3, READY AFTER PREREQUISITES 20)                                                                      |
| Requires approval or decision            | 7                                                                                                               |
| Blocked                                  | 8                                                                                                               |
| Deferred (R1, R2, ADV)                   | 3                                                                                                               |
| Dependency graph                         | 41 nodes, 66 declared edges, 46 serialization edges added for shared files, longest chain 16 packages, cycles 0 |
| Relative complexity                      | High 12, Medium 22, Low 7 (no dates, team sizes or estimates are given)                                         |

## 3. Principles

1. **Preserve and extend**: every package extends the existing assistant (`assistant.controller.ts`, `assistant-core.ts`, `apps/web/src/assistant*.js`, `modules/ai`); no parallel path, no duplicate registry, no new deployable.
2. **Tests before change**: characterization and test infrastructure precede any extraction.
3. **One module or one contract slice per package**, independently testable (`governance/11`).
4. **Stand-in first**: real provider work is blocked (VF-03); everything else uses the stand-in.
5. **Writes last and gated**: class C work is blocked until the enforcement point and approval record are decided (VF-01, VF-02).
6. **No guessing**: unverified paths, names and thresholds are marked TO BE CONFIRMED or DECISION REQUIRED.
7. **Change control**: any change to a frozen requirement, contract, module boundary or security rule follows `governance/10`.

## 4. Documents of this plan

| File                                          | Content                                                            |
| --------------------------------------------- | ------------------------------------------------------------------ |
| `IMPLEMENTATION_WORK_PACKAGE_CATALOG.md`      | All 41 work packages with the 24 required fields                   |
| `IMPLEMENTATION_DEPENDENCY_MATRIX.md`         | Dependencies, graph, matrix                                        |
| `IMPLEMENTATION_SEQUENCE_AND_ROADMAP.md`      | Stages, order, parallel groups, blocked packages                   |
| `FOUNDATION_IMPLEMENTATION_PLAN.md`           | Foundation items and evidence                                      |
| `BUSINESS_ACTION_IMPLEMENTATION_PLAN.md`      | Governed business action sequence                                  |
| `TEST_ENGINEERING_PLAN.md`                    | Test kinds per package and gates                                   |
| `CHANGE_BUDGET_AND_SAFETY_GATES.md`           | Budgets, protected scope, approvals, rollback                      |
| `ENGINEERING_OWNERSHIP_AND_DELIVERY_MODEL.md` | Roles, criteria, evidence retention                                |
| `IMPLEMENTATION_TRACEABILITY_MATRIX.md`       | Work package to requirement, component, module, contract, security |
| `IMPLEMENTATION_RISKS_AND_BLOCKERS.md`        | Risks, blockers, decision dependencies                             |
| `PROMPT_08_COMPLETION_REPORT.md`              | Final report and status                                            |

Nothing in this plan starts implementation. Each package starts only on the owner's instruction (`governance/13` EC-W7).
