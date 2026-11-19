# 11 Traceability Matrix

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

## Requirement to work package

Requirement IDs are those of `prs/` (checked to exist by the validation script).

| Requirement | Work packages          |
| ----------- | ---------------------- |
| FR-ACT-01   | WP-I12                 |
| FR-ACT-03   | WP-I12                 |
| FR-ACT-04   | WP-I12, WP-I17         |
| FR-ACT-05   | WP-I12                 |
| FR-ACT-06   | WP-I12, WP-I17         |
| FR-ACT-07   | WP-I12, WP-I17         |
| FR-ACT-08   | WP-I12, WP-I17         |
| FR-ACT-10   | WP-I12                 |
| FR-ACT-13   | WP-I12, WP-I14         |
| FR-CNV-01   | WP-I01, WP-I05         |
| FR-CNV-05   | WP-I02, WP-I07         |
| FR-CNV-08   | WP-I02, WP-I08, WP-I09 |
| FR-CNV-10   | WP-I04                 |
| FR-CNV-11   | WP-I07                 |
| FR-CNV-12   | WP-I07                 |
| FR-CNV-13   | WP-I10                 |
| FR-CTX-01   | WP-I10                 |
| FR-CTX-02   | WP-I10                 |
| FR-CTX-04   | WP-I10                 |
| FR-CTX-06   | WP-I07, WP-I10         |
| FR-GOV-02   | WP-I14                 |
| FR-GOV-07   | WP-I15, WP-I16         |
| FR-GOV-08   | WP-I16                 |
| FR-LNG-01   | WP-I04, WP-I05, WP-I15 |
| FR-LNG-02   | WP-I04                 |
| FR-LNG-03   | WP-I05, WP-I15         |
| FR-LNG-04   | WP-I05                 |
| FR-LNG-05   | WP-I04                 |
| FR-LNG-06   | WP-I06                 |
| FR-UX-01    | WP-I13                 |
| FR-UX-02    | WP-I02                 |
| FR-UX-03    | WP-I02                 |
| FR-UX-04    | WP-I02                 |
| FR-UX-05    | WP-I11                 |
| FR-UX-06    | WP-I02, WP-I11         |
| FR-UX-07    | WP-I13                 |
| FR-UX-08    | WP-I01, WP-I04         |
| FR-VOI-01   | WP-I01, WP-I03         |
| FR-VOI-02   | WP-I03                 |
| FR-VOI-03   | WP-I03, WP-I08         |
| FR-VOI-04   | WP-I06, WP-I12, WP-I17 |
| FR-VOI-05   | WP-I03, WP-I04, WP-I06 |
| FR-VOI-06   | WP-I09                 |
| FR-VOI-07   | WP-I06                 |
| FR-VOI-10   | WP-I12, WP-I17         |
| FR-VOI-11   | WP-I13                 |
| NF-06       | WP-I13                 |
| NF-07       | WP-I11                 |
| NF-09       | WP-I13                 |
| NF-11       | WP-I09, WP-I14         |
| NF-12       | WP-I14                 |
| NF-14       | WP-I15, WP-I16         |

## New package to existing packages and decisions

| New    | Existing packages used         | Decisions                          |
| ------ | ------------------------------ | ---------------------------------- |
| WP-I01 | WP-T2b, WP-F4                  | -                                  |
| WP-I02 | WP-T1b                         | -                                  |
| WP-I03 | WP-T6a                         | D-I06                              |
| WP-I04 | WP-T1a                         | D-I02 (APPROVED)                   |
| WP-I05 | WP-T11a                        | -                                  |
| WP-I06 | WP-T6a, WP-T6c                 | D-I04 (APPROVED), D-I06, D-I08     |
| WP-I07 | WP-F4, WP-T4                   | D-I03 (APPROVED)                   |
| WP-I08 | WP-T6a, WP-T2b                 | D-I05, D-I06                       |
| WP-I09 | WP-F5                          | -                                  |
| WP-I10 | WP-T1c, WP-F4, WP-F2           | D-I03 (APPROVED), PD-12            |
| WP-I11 | WP-T12a, WP-T1b                | D-I07                              |
| WP-I12 | WP-T3a, WP-T3d, WP-T6c, WP-T3b | D-I01 (APPROVED)                   |
| WP-I13 | WP-T6b, WP-T12b, WP-T10a       | D-I04 (APPROVED), D-I09            |
| WP-I14 | WP-T10b, WP-T14a               | D-I01 (APPROVED), D-I09            |
| WP-I15 | WP-T11a, WP-T6a, WP-F0         | D-I06, D-I08                       |
| WP-I16 | WP-T14b, WP-T14c               | D-I01 (APPROVED), D-I04 (APPROVED) |
| WP-I17 | WP-T6c, WP-T3a                 | D-I01 (APPROVED), D-I04 (APPROVED) |

## Governance records to package

| Record                           | Packages                                           | Note                                                           |
| -------------------------------- | -------------------------------------------------- | -------------------------------------------------------------- |
| ACR-010 (PREPARED, NOT APPROVED) | WP-I17 (and its dependents WP-I12, WP-I03, WP-I16) | Security-critical; independent Security Lead approval required |
| OA-01 to OA-08                   | WP-I17                                             | Owner authorisations of Prompt 11F                             |
| Incident P1 to P4                | WP-I17                                             | Investigation, not a package                                   |

## Closure of open points O1 to O5 (Prompt 11H)

| Open point | Proposed resolution                                             | Packages and gates      | Status                                          |
| ---------- | --------------------------------------------------------------- | ----------------------- | ----------------------------------------------- |
| O1         | State-transition model, `16` section 1                          | WP-I17, L21 to L23, G19 | PROPOSED, pending reviewer acceptance           |
| O2         | Separate reviewer roles and record fields, `14`, `16` section 3 | ACR-010 reviews, G20    | PENDING human reviews                           |
| O3         | Independence rule and evidence, `16` section 4                  | ACR-010 reviews, G20    | PENDING human reviews                           |
| O4         | Presentation requirements, `16` section 5                       | WP-I17, WP-I12          | Visual design PENDING owner approval at kickoff |
| O5         | Residual-risk analysis and blocked operations, `16` section 2   | WP-T3b, WP-I12, G22     | Owner risk acceptance PENDING                   |

## Frozen decision to package

| Decision                                                                                                                | Packages                                                                 |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Text and Voice                                                                                                          | WP-I01, WP-I02, WP-I03                                                   |
| English, Hindi, Marathi committed; all application languages preserved; fallback (D-I02 APPROVED)                       | WP-I04, WP-I05, WP-I06, WP-I08, WP-I09, WP-I15                           |
| Hinglish (mandatory, D-I02 APPROVED)                                                                                    | WP-I05, WP-I04, WP-I15                                                   |
| Mixed autonomy (D-I01 APPROVED)                                                                                         | WP-I12 and its dependents WP-I06, WP-I08, WP-I09, WP-I13, WP-I14, WP-I16 |
| Agro 360 AI only                                                                                                        | all (scope rule)                                                         |
| Technology by evidence, separate approval; browser-native speech baseline (D-I04 APPROVED); verification items V1 to V8 | `06`, WP-I03, WP-I06, WP-I08, WP-I09, WP-I13, WP-I16                     |
