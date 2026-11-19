# 14 Baseline Traceability Index

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

## 1. Chain and documents

| Layer        | Content                       | IDs            | Count | Authoritative document | Traceability document     |
| ------------ | ----------------------------- | -------------- | ----- | ---------------------- | ------------------------- |
| Product      | Objectives                    | PO-nn          | 12    | `prs/01`               | `prs/17`                  |
| Product      | Personas                      | PE-nn          | 11    | `prs/03`               | `prs/17`                  |
| Product      | Functional requirements       | FR-AAA-nn      | 141   | `prs/04`               | `prs/17`, `validation/03` |
| Product      | Non-functional requirements   | NF-nn          | 15    | `prs/05`               | `arch/16`, `modules/18`   |
| Product      | Product security requirements | SR-nn          | 15    | `prs/05`               | `security/16`             |
| Product      | Use cases                     | AUC-nn         | 26    | `prs/14`               | `prs/17`                  |
| Architecture | Components                    | CMP-nn         | 34    | `arch/03`              | `arch/16`                 |
| Architecture | Decision records              | ADR-AR-nn      | 15    | `arch/14`              | `arch/16`                 |
| Architecture | Architecture risks            | XR-nn          | 20    | `arch/15`              | `validation/15`           |
| Modules      | Modules                       | MOD-nnn        | 18    | `modules/02`           | `modules/18`              |
| Modules      | Integration contracts         | INT-nn         | 30    | `modules/06`           | `modules/08`              |
| Contracts    | Data contracts                | ADC-nn         | 14    | `contracts/03`         | `contracts/19`            |
| Contracts    | API contracts                 | API-Xn         | 29    | `contracts/05`         | `contracts/19`            |
| Contracts    | Events                        | EV-Ann, EV-Bnn | 18    | `contracts/08`         | `contracts/09`            |
| Security     | Security requirements         | SEC-AAA-nn     | 82    | `security/01`          | `security/16`             |
| Security     | Threats                       | TH-nn          | 38    | `security/12`          | `security/13`, `16`       |
| Security     | Security tests                | ST-nn          | 30    | `security/14`          | `security/16`             |
| Validation   | Findings                      | VF-nn          | 23    | `validation/16`        | `03` of this set          |
| Governance   | Change requests               | ACR-nnn        | 3     | `10` section 7         | this index                |

## 2. Baseline element to documents

| Baseline element (Prompt 07 s7) | Documents                                                              | Files                                         |
| ------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------- |
| A Product baseline              | prs/01, 02, 03, 04, 05, 15, 16                                         | prs                                           |
| B Architecture baseline         | arch/01 to 04, modules/01 to 04, 07                                    | arch, modules                                 |
| C Contract baseline             | modules/05, 06; contracts/03, 05, 08, 16                               | modules, contracts                            |
| D Security baseline             | security/01 to 11, 16, 17                                              | security                                      |
| E Quality baseline              | prs/05, 18; modules/12 to 14; security/14; contracts/18; validation/13 | prs, modules, security, contracts, validation |

## 3. Chain for one example (record_payment)

PO-07 to FR-ACT-05, FR-ACT-06, FR-ACT-07, FR-VER-01 (`prs/04`) to CMP-21, 22, 23, 24 (`arch/03`) to MOD-008, MOD-009, MOD-010 (`modules/02`) to API-D1 to API-D7, ADC-07 to ADC-10, EV-A03 to EV-A07 (`contracts/`) to SEC-ACT-04, SEC-APR-01 to SEC-APR-07 (`security/01`) to ST-15, ST-16 (`security/14`) to AC-FR-ACT-05 (`prs/04`). Open: enforcement point (VF-01).

Full per-requirement chains for all 141 functional requirements: `validation/03` section 3.
