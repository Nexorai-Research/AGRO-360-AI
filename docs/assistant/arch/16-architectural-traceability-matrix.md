# 16 Architectural Traceability Matrix

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

Every functional requirement of the PRS maps to at least one component, a governing decision record, a risk and a verification method.

| FR        | Release | State             | Components                  | ADR                   | Risk  | Verification (PRS test layer) |
| --------- | ------- | ----------------- | --------------------------- | --------------------- | ----- | ----------------------------- |
| FR-CNV-01 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV                            |
| FR-CNV-02 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV,UT                         |
| FR-CNV-03 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | IT,EV                         |
| FR-CNV-04 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV                            |
| FR-CNV-05 | MVP     | Exists [V]        | CMP-07,CMP-13               | ADR-AR-02, 03         | XR-03 | UT,EV                         |
| FR-CNV-06 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV,IT                         |
| FR-CNV-07 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV                            |
| FR-CNV-08 | MVP     | Partly exists [V] | CMP-34,CMP-09,CMP-11        | ADR-AR-02, 03         | XR-03 | IT,UX                         |
| FR-CNV-09 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV                            |
| FR-CNV-10 | MVP     | Partly exists [V] | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV                            |
| FR-CNV-11 | R1      | Does not exist    | CMP-06,CMP-07,CMP-17        | ADR-AR-02, 03         | XR-03 | IT,SEC                        |
| FR-CNV-12 | R2      | Does not exist    | CMP-13,CMP-11               | ADR-AR-02, 03         | XR-03 | EV                            |
| FR-CNV-13 | R1      | Does not exist    | CMP-13,CMP-29               | ADR-AR-02, 03         | XR-03 | UT,UX                         |
| FR-TXT-01 | MVP     | Exists [V]        | CMP-01,CMP-09               | ADR-AR-01             | XR-09 | UX,IT                         |
| FR-TXT-02 | MVP     | Partly exists [V] | CMP-01,CMP-09               | ADR-AR-01             | XR-09 | EV,UX                         |
| FR-TXT-03 | MVP     | Does not exist    | CMP-01                      | ADR-AR-01             | XR-09 | SEC                           |
| FR-TXT-04 | MVP     | Partly exists [V] | CMP-01,CMP-09               | ADR-AR-01             | XR-09 | UX,IT                         |
| FR-TXT-05 | R1      | Does not exist    | CMP-01,CMP-09               | ADR-AR-01             | XR-09 | UX                            |
| FR-TXT-06 | R1      | Does not exist    | CMP-20,CMP-01               | ADR-AR-01             | XR-09 | IT                            |
| FR-VOI-01 | MVP     | Exists [V]        | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX                            |
| FR-VOI-02 | MVP     | Exists [V]        | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX                            |
| FR-VOI-03 | MVP     | Exists [V]        | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UT,UX                         |
| FR-VOI-04 | MVP     | Partly exists [V] | CMP-02,CMP-05               | ADR-AR-12             | XR-07 | UT,EV                         |
| FR-VOI-05 | MVP     | Exists [V]        | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX                            |
| FR-VOI-06 | MVP     | Exists [V]        | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX                            |
| FR-VOI-07 | R1      | Does not exist    | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX                            |
| FR-VOI-08 | R1      | Does not exist    | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX,SEC                        |
| FR-VOI-09 | R2      | Does not exist    | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX,SEC                        |
| FR-VOI-10 | MVP     | Does not exist    | CMP-05,CMP-02               | ADR-AR-12             | XR-07 | UT,EV                         |
| FR-VOI-11 | MVP     | Does not exist    | CMP-02,CMP-09               | ADR-AR-12             | XR-07 | UX                            |
| FR-VIS-01 | MVP     | Exists [V]        | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX                            |
| FR-VIS-02 | MVP     | Exists [V]        | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX                            |
| FR-VIS-03 | MVP     | Exists [V]        | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX                            |
| FR-VIS-04 | MVP     | Exists [V]        | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX                            |
| FR-VIS-05 | R1      | Does not exist    | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX                            |
| FR-VIS-06 | R1      | Does not exist    | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX                            |
| FR-VIS-07 | ADV     | Does not exist    | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX,PERF                       |
| FR-VIS-08 | ADV     | Partly exists [V] | CMP-04                      | ADR-AR-12             | XR-12 | UX,SEC                        |
| FR-VIS-09 | FUT     | Does not exist    | CMP-03,CMP-04               | ADR-AR-12             | XR-12 | UX                            |
| FR-MMD-01 | R1      | Partly exists [V] | CMP-18                      | ADR-AR-06, 12         | XR-04 | IT,EV                         |
| FR-MMD-02 | R1      | Partly exists [V] | CMP-18                      | ADR-AR-06, 12         | XR-04 | IT                            |
| FR-MMD-03 | R2      | Partly exists [V] | CMP-18                      | ADR-AR-06, 12         | XR-04 | IT                            |
| FR-MMD-04 | R2      | Partly exists [V] | CMP-18                      | ADR-AR-06, 12         | XR-04 | EV                            |
| FR-MMD-05 | R2      | Partly exists [V] | CMP-18                      | ADR-AR-06, 12         | XR-04 | IT                            |
| FR-MMD-06 | R1      | Does not exist    | CMP-18,CMP-11               | ADR-AR-06, 12         | XR-04 | EV,SEC                        |
| FR-MMD-07 | MVP     | Exists [V]        | CMP-15                      | ADR-AR-06, 12         | XR-04 | UT,EV                         |
| FR-MMD-08 | FUT     | Does not exist    | CMP-18                      | ADR-AR-06, 12         | XR-04 | UX                            |
| FR-APP-01 | MVP     | Exists [V]        | CMP-15,CMP-08               | ADR-AR-05             | XR-11 | UT                            |
| FR-APP-02 | MVP     | Exists [V]        | CMP-15,CMP-29               | ADR-AR-05             | XR-11 | UT,EV                         |
| FR-APP-03 | MVP     | Exists [V]        | CMP-15,CMP-08               | ADR-AR-05             | XR-11 | UT                            |
| FR-APP-04 | MVP     | Exists [V]        | CMP-15,CMP-08               | ADR-AR-05             | XR-11 | UT,EV                         |
| FR-APP-05 | MVP     | Exists [V]        | CMP-15,CMP-08               | ADR-AR-05             | XR-11 | UT                            |
| FR-CTX-01 | MVP     | Exists [V]        | CMP-29                      | ADR-AR-08, 14         | XR-06 | SEC                           |
| FR-CTX-02 | MVP     | Partly exists [V] | CMP-29,CMP-14               | ADR-AR-08, 14         | XR-06 | IT                            |
| FR-CTX-03 | MVP     | Does not exist    | CMP-14,CMP-08               | ADR-AR-08, 14         | XR-06 | UT                            |
| FR-CTX-04 | R1      | Does not exist    | CMP-14,CMP-08               | ADR-AR-08, 14         | XR-06 | UT,SEC                        |
| FR-CTX-05 | MVP     | Partly exists [V] | CMP-14,CMP-08               | ADR-AR-08, 14         | XR-06 | IT,EV                         |
| FR-CTX-06 | R1      | Does not exist    | CMP-14,CMP-08               | ADR-AR-08, 14         | XR-06 | UT                            |
| FR-CTX-07 | MVP     | Partly exists [V] | CMP-14,CMP-08               | ADR-AR-08, 14         | XR-06 | IT,SEC                        |
| FR-CTX-08 | R1      | Does not exist    | CMP-07,CMP-11               | ADR-AR-08, 14         | XR-06 | UT                            |
| FR-MEM-01 | MVP     | Exists [V]        | CMP-07                      | ADR-AR-09, 14         | XR-08 | UT                            |
| FR-MEM-02 | R1      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | IT                            |
| FR-MEM-03 | R1      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | IT                            |
| FR-MEM-04 | R2      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | IT                            |
| FR-MEM-05 | R1      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | IT                            |
| FR-MEM-06 | R1      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | IT,SEC                        |
| FR-MEM-07 | R1      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | UT,EV                         |
| FR-MEM-08 | R1      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | EV                            |
| FR-MEM-09 | R1      | Does not exist    | CMP-17,CMP-31               | ADR-AR-09, 14         | XR-08 | EV,SEC                        |
| FR-BIZ-01 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT,EV                         |
| FR-BIZ-02 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-03 | R1      | Partly exists [V] | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-04 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-05 | R1      | Partly exists [V] | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-06 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-07 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-08 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT,EV                         |
| FR-BIZ-09 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-10 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT,SEC                        |
| FR-BIZ-11 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-12 | R1      | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-13 | R1      | Partly exists [V] | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-14 | R1      | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-15 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-16 | R1      | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-17 | R1      | Partly exists [V] | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-18 | MVP     | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-19 | R1      | Partly exists [V] | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT,SEC                        |
| FR-BIZ-20 | R1      | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-21 | R1      | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT,EV                         |
| FR-BIZ-22 | R1      | Exists [V]        | CMP-26,CMP-14               | ADR-AR-08, 06         | XR-13 | IT                            |
| FR-BIZ-23 | R1      | Does not exist    | CMP-16                      | ADR-AR-08, 06         | XR-13 | EV                            |
| FR-ACT-01 | MVP     | Partly exists [V] | CMP-21,CMP-22,CMP-23,CMP-24 | ADR-AR-04, 05, 06, 07 | XR-02 | UT                            |
| FR-ACT-02 | MVP     | Exists [V]        | CMP-22,CMP-26               | ADR-AR-04, 05, 06, 07 | XR-02 | IT                            |
| FR-ACT-03 | R1      | Partly exists [V] | CMP-21,CMP-22,CMP-23,CMP-24 | ADR-AR-04, 05, 06, 07 | XR-02 | IT                            |
| FR-ACT-04 | MVP     | Partly exists [V] | CMP-05,CMP-24               | ADR-AR-04, 05, 06, 07 | XR-02 | UT,EV                         |
| FR-ACT-05 | MVP     | Does not exist    | CMP-21,CMP-22,CMP-23,CMP-24 | ADR-AR-04, 05, 06, 07 | XR-02 | IT,SEC                        |
| FR-ACT-06 | MVP     | Does not exist    | CMP-21,CMP-22,CMP-23,CMP-24 | ADR-AR-04, 05, 06, 07 | XR-02 | IT                            |
| FR-ACT-07 | MVP     | Partly exists [V] | CMP-21,CMP-22,CMP-23,CMP-24 | ADR-AR-04, 05, 06, 07 | XR-02 | IT                            |
| FR-ACT-08 | MVP     | Exists [V]        | CMP-21,CMP-22,CMP-23,CMP-24 | ADR-AR-04, 05, 06, 07 | XR-02 | UT                            |
| FR-ACT-09 | R1      | Exists [V]        | CMP-21,CMP-22,CMP-23,CMP-24 | ADR-AR-04, 05, 06, 07 | XR-02 | IT                            |
| FR-ACT-10 | MVP     | Does not exist    | CMP-22,CMP-21               | ADR-AR-04, 05, 06, 07 | XR-02 | EV,SEC                        |
| FR-ACT-11 | MVP     | Partly exists [V] | CMP-11,CMP-22               | ADR-AR-04, 05, 06, 07 | XR-02 | EV,SEC                        |
| FR-ACT-12 | MVP     | Does not exist    | CMP-11                      | ADR-AR-04, 05, 06, 07 | XR-02 | UT                            |
| FR-ACT-13 | MVP     | Partly exists [V] | CMP-25                      | ADR-AR-04, 05, 06, 07 | XR-02 | IT                            |
| FR-VER-01 | MVP     | Does not exist    | CMP-24,CMP-20               | ADR-AR-06             | XR-02 | IT                            |
| FR-VER-02 | MVP     | Does not exist    | CMP-24,CMP-20               | ADR-AR-06             | XR-02 | IT                            |
| FR-VER-03 | R1      | Exists [V]        | CMP-20                      | ADR-AR-06             | XR-02 | IT                            |
| FR-VER-04 | R1      | Does not exist    | CMP-24,CMP-20               | ADR-AR-06             | XR-02 | EV                            |
| FR-PRO-01 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-02 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-03 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-04 | R2      | Does not exist    | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-05 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-06 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-07 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-08 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT                            |
| FR-PRO-09 | R1      | Partly exists [V] | CMP-19,CMP-27               | ADR-AR-11             | XR-15 | IT,UX                         |
| FR-PRO-10 | R1      | Does not exist    | CMP-19,CMP-29               | ADR-AR-11             | XR-15 | IT,SEC                        |
| FR-LNG-01 | MVP     | Partly exists [V] | CMP-13,CMP-02               | ADR-AR-02             | XR-14 | EV                            |
| FR-LNG-02 | MVP     | Exists [V]        | CMP-13,CMP-15               | ADR-AR-02             | XR-14 | EV,UT                         |
| FR-LNG-03 | MVP     | Exists [V]        | CMP-13,CMP-02               | ADR-AR-02             | XR-14 | UT,EV                         |
| FR-LNG-04 | MVP     | Partly exists [V] | CMP-13,CMP-02               | ADR-AR-02             | XR-14 | UT,EV                         |
| FR-LNG-05 | MVP     | Does not exist    | CMP-13,CMP-02               | ADR-AR-02             | XR-14 | EV                            |
| FR-LNG-06 | MVP     | Partly exists [V] | CMP-13,CMP-02               | ADR-AR-02             | XR-14 | UT                            |
| FR-UX-01  | MVP     | Partly exists [V] | CMP-01,CMP-05               | ADR-AR-01             | XR-09 | UX                            |
| FR-UX-02  | MVP     | Partly exists [V] | CMP-01,CMP-05               | ADR-AR-01             | XR-09 | UX                            |
| FR-UX-03  | MVP     | Does not exist    | CMP-05                      | ADR-AR-01             | XR-09 | UX                            |
| FR-UX-04  | MVP     | Partly exists [V] | CMP-01,CMP-05               | ADR-AR-01             | XR-09 | UX,IT                         |
| FR-UX-05  | MVP     | Partly exists [V] | CMP-01,CMP-05               | ADR-AR-01             | XR-09 | UX                            |
| FR-UX-06  | MVP     | Partly exists [V] | CMP-01,CMP-05               | ADR-AR-01             | XR-09 | UX                            |
| FR-UX-07  | R1      | Does not exist    | CMP-06,CMP-31               | ADR-AR-01             | XR-09 | UX,IT                         |
| FR-UX-08  | MVP     | Exists [V]        | CMP-01,CMP-05               | ADR-AR-01             | XR-09 | UX                            |
| FR-GOV-01 | MVP     | Exists [V]        | CMP-30,CMP-25,CMP-29        | ADR-AR-13, 14, 15     | XR-10 | IT                            |
| FR-GOV-02 | MVP     | Exists [V]        | CMP-25                      | ADR-AR-13, 14, 15     | XR-10 | IT                            |
| FR-GOV-03 | R1      | Partly exists [V] | CMP-32,CMP-25               | ADR-AR-13, 14, 15     | XR-10 | IT                            |
| FR-GOV-04 | MVP     | Exists [V]        | CMP-29,CMP-31               | ADR-AR-13, 14, 15     | XR-10 | SEC                           |
| FR-GOV-05 | MVP     | Partly exists [V] | CMP-30,CMP-25,CMP-29        | ADR-AR-13, 14, 15     | XR-10 | IT                            |
| FR-GOV-06 | R1      | Does not exist    | CMP-30                      | ADR-AR-13, 14, 15     | XR-10 | IT,PERF                       |
| FR-GOV-07 | MVP     | Exists [V]        | CMP-33,CMP-12               | ADR-AR-13, 14, 15     | XR-10 | EV                            |
| FR-GOV-08 | R1      | Does not exist    | CMP-32,CMP-30               | ADR-AR-13, 14, 15     | XR-10 | MAN                           |

## NF and SR mapping

| ID    | Components                     | ADR               |
| ----- | ------------------------------ | ----------------- |
| NF-01 | CMP-34, CMP-12, CMP-11         | ADR-AR-03         |
| NF-02 | CMP-32, CMP-30                 | ADR-AR-13         |
| NF-03 | CMP-32, CMP-09, CMP-02         | ADR-AR-12         |
| NF-04 | CMP-30, CMP-19                 | ADR-AR-13         |
| NF-05 | CMP-22, CMP-29, CMP-25         | ADR-AR-04         |
| NF-06 | CMP-12, CMP-02, CMP-31         | ADR-AR-03, 12     |
| NF-07 | CMP-01, CMP-03                 | ADR-AR-01         |
| NF-08 | all (module boundaries)        | ADR-AR-02         |
| NF-09 | CMP-25                         | ADR-AR-15         |
| NF-10 | CMP-29, CMP-17, CMP-16, CMP-14 | ADR-AR-14         |
| NF-11 | CMP-24                         | ADR-AR-06         |
| NF-12 | CMP-32                         | ADR-AR-13         |
| NF-13 | CMP-30, CMP-32                 | ADR-AR-13         |
| NF-14 | CMP-33                         | ADR-AR-03         |
| NF-15 | CMP-31                         | ADR-AR-09         |
| SR-01 | CMP-29, CMP-10                 | ADR-AR-04..07, 14 |
| SR-02 | CMP-22, CMP-29                 | ADR-AR-04..07, 14 |
| SR-03 | CMP-22, CMP-24                 | ADR-AR-04..07, 14 |
| SR-04 | CMP-21, CMP-22, CMP-23, CMP-05 | ADR-AR-04..07, 14 |
| SR-05 | CMP-15, CMP-17, CMP-25         | ADR-AR-04..07, 14 |
| SR-06 | CMP-14, CMP-13                 | ADR-AR-04..07, 14 |
| SR-07 | CMP-11, CMP-13, CMP-18         | ADR-AR-04..07, 14 |
| SR-08 | CMP-25                         | ADR-AR-04..07, 14 |
| SR-09 | CMP-30, CMP-11                 | ADR-AR-04..07, 14 |
| SR-10 | CMP-02, CMP-04, CMP-31         | ADR-AR-04..07, 14 |
| SR-11 | CMP-17, CMP-31, CMP-06         | ADR-AR-04..07, 14 |
| SR-12 | CMP-26, CMP-29                 | ADR-AR-04..07, 14 |
| SR-13 | CMP-01                         | ADR-AR-04..07, 14 |
| SR-14 | CMP-29, CMP-17, CMP-16         | ADR-AR-04..07, 14 |
| SR-15 | CMP-24                         | ADR-AR-04..07, 14 |

## Validation correction (VF-13, applied 2026-11-18 under change record ACR-001)

CMP-10 (Assistant Gateway) also supports FR-GOV-01 (switches and quota), FR-GOV-06 (request limits) and FR-CNV-08 (error recovery); the matrix rows above list the primary components only. CMP-28 (External Integration Gateway) has no requirement of its own and is conditional: it applies only if an assistant feature needs an outside system (see `arch/03`).
