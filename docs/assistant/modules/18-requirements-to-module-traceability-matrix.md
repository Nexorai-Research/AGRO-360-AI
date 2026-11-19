# 18 Requirements-to-Module Traceability Matrix

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

Every functional requirement has one primary owning module and, where needed, supporting modules. Components come from `arch/16`.

| FR        | Release | Primary module | Supporting modules | Components                  | Note                               |
| --------- | ------- | -------------- | ------------------ | --------------------------- | ---------------------------------- |
| FR-CNV-01 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-02 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-03 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-04 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-05 | MVP     | MOD-001        | MOD-002            | CMP-07,CMP-13               |                                    |
| FR-CNV-06 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-07 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-08 | MVP     | MOD-002        | MOD-001, MOD-006   | CMP-34,CMP-09,CMP-11        |                                    |
| FR-CNV-09 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-10 | MVP     | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-11 | R1      | MOD-012        | MOD-001            | CMP-06,CMP-07,CMP-17        |                                    |
| FR-CNV-12 | R2      | MOD-002        | MOD-006            | CMP-13,CMP-11               |                                    |
| FR-CNV-13 | R1      | MOD-002        | -                  | CMP-13,CMP-29               |                                    |
| FR-TXT-01 | MVP     | MOD-001        | -                  | CMP-01,CMP-09               |                                    |
| FR-TXT-02 | MVP     | MOD-001        | -                  | CMP-01,CMP-09               |                                    |
| FR-TXT-03 | MVP     | MOD-001        | -                  | CMP-01                      |                                    |
| FR-TXT-04 | MVP     | MOD-001        | -                  | CMP-01,CMP-09               |                                    |
| FR-TXT-05 | R1      | MOD-001        | -                  | CMP-01,CMP-09               |                                    |
| FR-TXT-06 | R1      | MOD-015        | MOD-001            | CMP-20,CMP-01               |                                    |
| FR-VOI-01 | MVP     | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-02 | MVP     | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-03 | MVP     | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-04 | MVP     | MOD-003        | MOD-010            | CMP-02,CMP-05               |                                    |
| FR-VOI-05 | MVP     | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-06 | MVP     | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-07 | R1      | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-08 | R1      | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-09 | R2      | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VOI-10 | MVP     | MOD-010        | MOD-003            | CMP-05,CMP-02               |                                    |
| FR-VOI-11 | MVP     | MOD-003        | MOD-001            | CMP-02,CMP-09               |                                    |
| FR-VIS-01 | MVP     | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-VIS-02 | MVP     | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-VIS-03 | MVP     | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-VIS-04 | MVP     | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-VIS-05 | R1      | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-VIS-06 | R1      | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-VIS-07 | ADV     | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-VIS-08 | ADV     | MOD-018        | -                  | CMP-04                      |                                    |
| FR-VIS-09 | FUT     | MOD-018        | -                  | CMP-03,CMP-04               |                                    |
| FR-MMD-01 | R1      | MOD-013        | -                  | CMP-18                      |                                    |
| FR-MMD-02 | R1      | MOD-013        | -                  | CMP-18                      |                                    |
| FR-MMD-03 | R2      | MOD-013        | -                  | CMP-18                      |                                    |
| FR-MMD-04 | R2      | MOD-013        | -                  | CMP-18                      |                                    |
| FR-MMD-05 | R2      | MOD-013        | -                  | CMP-18                      |                                    |
| FR-MMD-06 | R1      | MOD-013        | MOD-006            | CMP-18,CMP-11               |                                    |
| FR-MMD-07 | MVP     | MOD-005        | -                  | CMP-15                      |                                    |
| FR-MMD-08 | FUT     | MOD-013        | -                  | CMP-18                      |                                    |
| FR-APP-01 | MVP     | MOD-005        | MOD-001            | CMP-15,CMP-08               |                                    |
| FR-APP-02 | MVP     | MOD-005        | -                  | CMP-15,CMP-29               |                                    |
| FR-APP-03 | MVP     | MOD-005        | MOD-001            | CMP-15,CMP-08               |                                    |
| FR-APP-04 | MVP     | MOD-005        | MOD-001            | CMP-15,CMP-08               |                                    |
| FR-APP-05 | MVP     | MOD-005        | MOD-001            | CMP-15,CMP-08               |                                    |
| FR-CTX-01 | MVP     | MOD-006        | -                  | CMP-29                      | platform identity used via gateway |
| FR-CTX-02 | MVP     | MOD-004        | -                  | CMP-29,CMP-14               |                                    |
| FR-CTX-03 | MVP     | MOD-004        | MOD-001            | CMP-14,CMP-08               |                                    |
| FR-CTX-04 | R1      | MOD-004        | MOD-001            | CMP-14,CMP-08               |                                    |
| FR-CTX-05 | MVP     | MOD-004        | MOD-001            | CMP-14,CMP-08               |                                    |
| FR-CTX-06 | R1      | MOD-004        | MOD-001            | CMP-14,CMP-08               |                                    |
| FR-CTX-07 | MVP     | MOD-004        | MOD-001            | CMP-14,CMP-08               |                                    |
| FR-CTX-08 | R1      | MOD-001        | MOD-006            | CMP-07,CMP-11               |                                    |
| FR-MEM-01 | MVP     | MOD-001        | -                  | CMP-07                      |                                    |
| FR-MEM-02 | R1      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-MEM-03 | R1      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-MEM-04 | R2      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-MEM-05 | R1      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-MEM-06 | R1      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-MEM-07 | R1      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-MEM-08 | R1      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-MEM-09 | R1      | MOD-012        | MOD-016            | CMP-17,CMP-31               |                                    |
| FR-BIZ-01 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-02 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-03 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-04 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-05 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-06 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-07 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-08 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-09 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-10 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-11 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-12 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-13 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-14 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-15 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-16 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-17 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-18 | MVP     | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-19 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-20 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-21 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-22 | R1      | MOD-009        | MOD-004            | CMP-26,CMP-14               |                                    |
| FR-BIZ-23 | R1      | MOD-011        | -                  | CMP-16                      |                                    |
| FR-ACT-01 | MVP     | MOD-008        | MOD-010, MOD-009   | CMP-21,CMP-22,CMP-23,CMP-24 |                                    |
| FR-ACT-02 | MVP     | MOD-010        | MOD-009            | CMP-22,CMP-26               |                                    |
| FR-ACT-03 | R1      | MOD-008        | MOD-010, MOD-009   | CMP-21,CMP-22,CMP-23,CMP-24 |                                    |
| FR-ACT-04 | MVP     | MOD-010        | MOD-009            | CMP-05,CMP-24               |                                    |
| FR-ACT-05 | MVP     | MOD-008        | MOD-010, MOD-009   | CMP-21,CMP-22,CMP-23,CMP-24 |                                    |
| FR-ACT-06 | MVP     | MOD-008        | MOD-010, MOD-009   | CMP-21,CMP-22,CMP-23,CMP-24 |                                    |
| FR-ACT-07 | MVP     | MOD-008        | MOD-010, MOD-009   | CMP-21,CMP-22,CMP-23,CMP-24 |                                    |
| FR-ACT-08 | MVP     | MOD-008        | MOD-010, MOD-009   | CMP-21,CMP-22,CMP-23,CMP-24 |                                    |
| FR-ACT-09 | R1      | MOD-008        | MOD-010, MOD-009   | CMP-21,CMP-22,CMP-23,CMP-24 |                                    |
| FR-ACT-10 | MVP     | MOD-010        | MOD-008            | CMP-22,CMP-21               |                                    |
| FR-ACT-11 | MVP     | MOD-006        | MOD-010            | CMP-11,CMP-22               |                                    |
| FR-ACT-12 | MVP     | MOD-006        | -                  | CMP-11                      |                                    |
| FR-ACT-13 | MVP     | MOD-016        | -                  | CMP-25                      |                                    |
| FR-VER-01 | MVP     | MOD-009        | MOD-015            | CMP-24,CMP-20               |                                    |
| FR-VER-02 | MVP     | MOD-009        | MOD-015            | CMP-24,CMP-20               |                                    |
| FR-VER-03 | R1      | MOD-015        | -                  | CMP-20                      |                                    |
| FR-VER-04 | R1      | MOD-009        | MOD-015            | CMP-24,CMP-20               |                                    |
| FR-PRO-01 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-02 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-03 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-04 | R2      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-05 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-06 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-07 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-08 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-09 | R1      | MOD-014        | -                  | CMP-19,CMP-27               |                                    |
| FR-PRO-10 | R1      | MOD-014        | -                  | CMP-19,CMP-29               |                                    |
| FR-LNG-01 | MVP     | MOD-002        | MOD-003            | CMP-13,CMP-02               |                                    |
| FR-LNG-02 | MVP     | MOD-002        | MOD-005            | CMP-13,CMP-15               |                                    |
| FR-LNG-03 | MVP     | MOD-002        | MOD-003            | CMP-13,CMP-02               |                                    |
| FR-LNG-04 | MVP     | MOD-002        | MOD-003            | CMP-13,CMP-02               |                                    |
| FR-LNG-05 | MVP     | MOD-002        | MOD-003            | CMP-13,CMP-02               |                                    |
| FR-LNG-06 | MVP     | MOD-002        | MOD-003            | CMP-13,CMP-02               |                                    |
| FR-UX-01  | MVP     | MOD-001        | MOD-010            | CMP-01,CMP-05               |                                    |
| FR-UX-02  | MVP     | MOD-001        | MOD-010            | CMP-01,CMP-05               |                                    |
| FR-UX-03  | MVP     | MOD-010        | -                  | CMP-05                      |                                    |
| FR-UX-04  | MVP     | MOD-001        | MOD-010            | CMP-01,CMP-05               |                                    |
| FR-UX-05  | MVP     | MOD-001        | MOD-010            | CMP-01,CMP-05               |                                    |
| FR-UX-06  | MVP     | MOD-001        | MOD-010            | CMP-01,CMP-05               |                                    |
| FR-UX-07  | R1      | MOD-012        | MOD-016            | CMP-06,CMP-31               |                                    |
| FR-UX-08  | MVP     | MOD-001        | MOD-010            | CMP-01,CMP-05               |                                    |
| FR-GOV-01 | MVP     | MOD-016        | -                  | CMP-30,CMP-25,CMP-29        |                                    |
| FR-GOV-02 | MVP     | MOD-016        | -                  | CMP-25                      |                                    |
| FR-GOV-03 | R1      | MOD-017        | MOD-016            | CMP-32,CMP-25               |                                    |
| FR-GOV-04 | MVP     | MOD-016        | -                  | CMP-29,CMP-31               |                                    |
| FR-GOV-05 | MVP     | MOD-016        | -                  | CMP-30,CMP-25,CMP-29        |                                    |
| FR-GOV-06 | R1      | MOD-016        | -                  | CMP-30                      |                                    |
| FR-GOV-07 | MVP     | MOD-015        | MOD-007            | CMP-33,CMP-12               |                                    |
| FR-GOV-08 | R1      | MOD-017        | MOD-016            | CMP-32,CMP-30               |                                    |

## Non-functional and security requirements to modules

| ID    | Modules                            |
| ----- | ---------------------------------- |
| NF-01 | MOD-002, MOD-007, MOD-006          |
| NF-02 | MOD-017, MOD-016                   |
| NF-03 | MOD-017, MOD-001, MOD-003          |
| NF-04 | MOD-016, MOD-014                   |
| NF-05 | MOD-010, MOD-016, MOD-009          |
| NF-06 | MOD-007, MOD-003, MOD-016          |
| NF-07 | MOD-001, MOD-018                   |
| NF-08 | all                                |
| NF-09 | MOD-016                            |
| NF-10 | MOD-012, MOD-011, MOD-004          |
| NF-11 | MOD-009                            |
| NF-12 | MOD-017                            |
| NF-13 | MOD-016, MOD-017                   |
| NF-14 | MOD-015                            |
| NF-15 | MOD-016, MOD-012                   |
| SR-01 | MOD-006, MOD-001                   |
| SR-02 | MOD-010, MOD-008                   |
| SR-03 | MOD-009, MOD-010                   |
| SR-04 | MOD-010, MOD-008                   |
| SR-05 | MOD-005, MOD-012                   |
| SR-06 | MOD-004, MOD-002, MOD-017          |
| SR-07 | MOD-006, MOD-002, MOD-013, MOD-011 |
| SR-08 | MOD-016, MOD-015                   |
| SR-09 | MOD-016, MOD-006                   |
| SR-10 | MOD-003, MOD-007, MOD-018          |
| SR-11 | MOD-012, MOD-016                   |
| SR-12 | MOD-004, MOD-014, MOD-009          |
| SR-13 | MOD-001, MOD-018                   |
| SR-14 | MOD-012, MOD-011, MOD-004          |
| SR-15 | MOD-009                            |

## Coverage

Functional requirements with a primary module: 141 of 141. Modules with at least one primary requirement: 17 of 18; modules with supporting requirements only: MOD-007.
