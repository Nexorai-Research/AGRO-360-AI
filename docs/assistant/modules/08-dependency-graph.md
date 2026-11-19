# 08 Dependency Graph

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

## 1. Module dependency matrix

Row depends on column. **M** mandatory, **o** optional.

|     | 001 | 002 | 003 | 004 | 005 | 006 | 007 | 008 | 009 | 010 | 011 | 012 | 013 | 014 | 015 | 016 | 017 | 018 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 001 |     |     | M   |     | M   | M   |     |     |     |     |     | o   |     | o   |     |     |     | M   |
| 002 |     |     |     |     |     |     | M   |     |     |     |     |     |     |     |     |     |     |     |
| 003 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | M   |
| 004 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| 005 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| 006 |     | M   |     | M   |     |     |     | M   | M   | M   | o   | o   | o   |     |     | M   |     |     |
| 007 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | M   |     |
| 008 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| 009 |     |     |     |     |     |     |     | M   |     | M   |     |     |     |     | M   | M   |     |     |
| 010 |     |     |     |     |     |     |     | M   |     |     |     |     |     |     |     | M   |     |     |
| 011 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| 012 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | M   |     |     |
| 013 |     |     |     |     |     |     | o   |     | M   |     |     |     |     |     |     |     |     |     |
| 014 |     |     |     | M   |     |     |     |     |     |     |     |     |     |     | o   |     |     |     |
| 015 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | o   |     |     |
| 016 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| 017 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| 018 |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |

(Column and row headers are the numeric part of MOD-0nn.)

## 2. Graph

```mermaid
graph TD
  MOD001 --> MOD006
  MOD001 --> MOD003
  MOD001 --> MOD005
  MOD001 -.-> MOD012
  MOD001 -.-> MOD014
  MOD001 --> MOD018
  MOD003 --> MOD018
  MOD006 --> MOD016
  MOD006 --> MOD004
  MOD006 -.-> MOD012
  MOD006 -.-> MOD011
  MOD006 --> MOD002
  MOD006 --> MOD008
  MOD006 --> MOD010
  MOD006 --> MOD009
  MOD006 -.-> MOD013
  MOD002 --> MOD007
  MOD013 -.-> MOD007
  MOD013 --> MOD009
  MOD009 --> MOD008
  MOD009 --> MOD010
  MOD009 --> MOD015
  MOD009 --> MOD016
  MOD010 --> MOD008
  MOD010 --> MOD016
  MOD012 --> MOD016
  MOD014 --> MOD004
  MOD014 -.-> MOD015
  MOD015 -.-> MOD016
  MOD007 --> MOD017
```

## 3. Levels and integration sequence

Level 0 modules depend on no other assistant module; a module can be integrated once its dependencies are.

| Level | Modules                                                       |
| ----- | ------------------------------------------------------------- |
| 0     | MOD-004, MOD-005, MOD-008, MOD-011, MOD-016, MOD-017, MOD-018 |
| 1     | MOD-003, MOD-007, MOD-010, MOD-012, MOD-015                   |
| 2     | MOD-002, MOD-009, MOD-014                                     |
| 3     | MOD-013                                                       |
| 4     | MOD-006                                                       |
| 5     | MOD-001                                                       |

## 4. Critical dependency register

| ID    | Dependency                                                      | Why critical                                        | Mitigation                                                    |
| ----- | --------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------- |
| CD-01 | MOD-016 Audit and Governance (used by 5 modules)                | Many modules fail or degrade if it changes or fails | Versioned contract, stand-in for tests, change control (`15`) |
| CD-02 | MOD-008 Business Tool Registry (used by 3 modules)              | Many modules fail or degrade if it changes or fails | Versioned contract, stand-in for tests, change control (`15`) |
| CD-03 | MOD-004 Business Context Intelligence (used by 2 modules)       | Many modules fail or degrade if it changes or fails | Versioned contract, stand-in for tests, change control (`15`) |
| CD-04 | MOD-007 AI Gateway and Provider Abstraction (used by 2 modules) | Many modules fail or degrade if it changes or fails | Versioned contract, stand-in for tests, change control (`15`) |
| CD-05 | MOD-009 Business Action Execution (used by 2 modules)           | Many modules fail or degrade if it changes or fails | Versioned contract, stand-in for tests, change control (`15`) |
| CD-06 | MOD-010 Permission and Approval Management (used by 2 modules)  | Many modules fail or degrade if it changes or fails | Versioned contract, stand-in for tests, change control (`15`) |
| CD-07 | MOD-009 to owner business modules                               | Execution correctness and invariants                | Owner endpoints only; re-read verification; no direct writes  |
| CD-08 | MOD-004 to M13 context service                                  | Grounded answers                                    | Existing suites unchanged; adapter tests                      |
| CD-09 | MOD-007 to external reasoning capability                        | All understanding                                   | Stand-in; offline mode in MOD-002                             |
| CD-10 | M06 PO and receipt aggregate port (MD-04)                       | Goods-receipt answers                               | Request to owner; limitation stated                           |

## 5. Mandatory versus optional

Mandatory chain for a read turn: MOD-001, 006, 016, 002, 007, 004 or 009, 008, 017. Optional (degrade): MOD-012 memory and history, MOD-011 knowledge, MOD-013 attachments, MOD-014 notices, MOD-018 preferences (defaults), MOD-003 voice (typing).

## 6. Deployment dependency assessment

No module needs a new deployable [P, DD-01]. Browser units ship with the existing web app; API units run in the existing API process; pure logic compiles with `modules/ai`. The worker is not required (no assistant consumer; ADR-AR-11). Database changes are needed later only for MOD-012, MOD-011 and possibly MOD-009 execution records and are separate approved migrations (not in this phase). The reasoning capability is an external runtime dependency behind MOD-007 with a stand-in for tests.

## Correction (ACR-004, VF-05)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

Event subscriptions are not dependency edges. The rule "sink modules depend on nothing" is read as applying to call dependencies. With this reading the nine producer-consumer pairs of the assistant events create no edge and no cycle. See `contracts/08`, section "Corrections".
