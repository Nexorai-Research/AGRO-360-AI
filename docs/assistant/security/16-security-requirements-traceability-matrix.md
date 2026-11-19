# 16 Security Requirements Traceability Matrix

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

Chain: product security requirement (SR, `prs/05`) to security requirement (SEC) to module (`modules/`) to threat to test. Generated from one data source; coverage checks below were computed when the document was generated.

| SEC         | Area                 | SR           | Modules                            | Threats             | Tests               |
| ----------- | -------------------- | ------------ | ---------------------------------- | ------------------- | ------------------- |
| SEC-AUTH-01 | Authentication       | SR-01        | MOD-006                            | TH-01, TH-03        | ST-01               |
| SEC-AUTH-02 | Authentication       | SR-01        | MOD-006                            | TH-01               | ST-01               |
| SEC-AUTH-03 | Authentication       | SR-01, SR-08 | MOD-006, MOD-016                   | TH-01               | ST-01               |
| SEC-AUTH-04 | Authentication       | SR-01        | MOD-002, MOD-006, MOD-012          | TH-02               | ST-10, ST-07        |
| SEC-AUTH-05 | Authentication       | SR-03        | MOD-006                            | TH-24, TH-38        | ST-02, ST-19        |
| SEC-AUTH-06 | Authentication       | SR-03, SR-04 | MOD-010, MOD-001                   | TH-38               | ST-19               |
| SEC-AUTH-07 | Authentication       | SR-01        | MOD-006                            | TH-03               | ST-01               |
| SEC-AUTH-08 | Authentication       | SR-02, SR-08 | MOD-016                            | TH-22               | ST-22               |
| SEC-AZ-01   | Authorization        | SR-02        | MOD-006, MOD-016                   | TH-23               | ST-03               |
| SEC-AZ-02   | Authorization        | SR-02, SR-03 | MOD-008, MOD-010, MOD-009          | TH-22, TH-24        | ST-03, ST-09        |
| SEC-AZ-03   | Authorization        | SR-02        | MOD-008, MOD-010                   | TH-22               | ST-22               |
| SEC-AZ-04   | Authorization        | SR-12        | MOD-004, MOD-009, MOD-014          | TH-25               | ST-08               |
| SEC-AZ-05   | Authorization        | SR-02        | MOD-008                            | TH-22               | ST-14               |
| SEC-AZ-06   | Authorization        | SR-02, SR-09 | MOD-010, MOD-016                   | TH-02, TH-26        | ST-25, ST-10        |
| SEC-AZ-07   | Authorization        | SR-02, SR-06 | MOD-010                            | TH-11               | ST-17, ST-03        |
| SEC-AZ-08   | Authorization        | SR-08        | MOD-016                            | TH-08               | ST-21               |
| SEC-TEN-01  | Tenant isolation     | SR-01, SR-14 | MOD-006, MOD-004, MOD-009          | TH-10, TH-36        | ST-07, ST-04        |
| SEC-TEN-02  | Tenant isolation     | SR-14        | MOD-011, MOD-012                   | TH-35, TH-10        | ST-05, ST-04        |
| SEC-TEN-03  | Tenant isolation     | SR-14        | MOD-004, MOD-012                   | TH-10               | ST-04               |
| SEC-TEN-04  | Tenant isolation     | SR-12, SR-14 | MOD-014                            | TH-18               | ST-29               |
| SEC-TEN-05  | Tenant isolation     | SR-14, SR-04 | MOD-010                            | TH-36               | ST-06               |
| SEC-TEN-06  | Tenant isolation     | SR-01        | MOD-006, MOD-009                   | TH-10, TH-36        | ST-07               |
| SEC-TEN-07  | Tenant isolation     | SR-03        | MOD-006                            | TH-24               | ST-09               |
| SEC-TEN-08  | Tenant isolation     | SR-06, SR-14 | MOD-017, MOD-016                   | TH-16, TH-10        | ST-17, ST-04        |
| SEC-AI-01   | AI security          | SR-07        | MOD-002, MOD-006, MOD-011, MOD-013 | TH-27, TH-28, TH-29 | ST-11, ST-12, ST-13 |
| SEC-AI-02   | AI security          | SR-04, SR-07 | MOD-008, MOD-009                   | TH-05               | ST-14               |
| SEC-AI-03   | AI security          | SR-04, SR-07 | MOD-006, MOD-010                   | TH-27, TH-30        | ST-11               |
| SEC-AI-04   | AI security          | SR-06        | MOD-002                            | TH-12               | ST-17               |
| SEC-AI-05   | AI security          | SR-13        | MOD-001                            | TH-13               | ST-23               |
| SEC-AI-06   | AI security          | SR-06, SR-07 | MOD-002, MOD-004                   | TH-37               | ST-28               |
| SEC-AI-07   | AI security          | SR-07        | MOD-011                            | TH-29, TH-37        | ST-13, ST-28        |
| SEC-AI-08   | AI security          | SR-08        | MOD-015                            | TH-26, TH-27        | ST-10, ST-11        |
| SEC-AI-09   | AI security          | SR-09        | MOD-006                            | TH-20, TH-30        | ST-20               |
| SEC-AI-10   | AI security          | SR-04        | MOD-006, MOD-010                   | TH-30               | ST-14, ST-15        |
| SEC-ACT-01  | Business action      | SR-04        | MOD-008                            | TH-30               | ST-14               |
| SEC-ACT-02  | Business action      | SR-02, SR-12 | MOD-009                            | TH-11, TH-25        | ST-03, ST-08        |
| SEC-ACT-03  | Business action      | SR-04        | MOD-009                            | TH-30               | ST-14               |
| SEC-ACT-04  | Business action      | SR-04, SR-15 | MOD-010, MOD-009                   | TH-04, TH-31, TH-32 | ST-15, ST-16        |
| SEC-ACT-05  | Business action      | SR-04        | MOD-010                            | TH-22, TH-30        | ST-14, ST-22        |
| SEC-ACT-06  | Business action      | SR-04, SR-15 | MOD-009                            | TH-09, TH-30        | ST-14, ST-22        |
| SEC-ACT-07  | Business action      | SR-15        | MOD-009                            | TH-31               | ST-16               |
| SEC-ACT-08  | Business action      | SR-15        | MOD-009                            | TH-30               | ST-14               |
| SEC-APR-01  | Approval             | SR-04        | MOD-010                            | TH-04               | ST-15               |
| SEC-APR-02  | Approval             | SR-04        | MOD-010                            | TH-32               | ST-15               |
| SEC-APR-03  | Approval             | SR-15        | MOD-010, MOD-009                   | TH-31               | ST-16               |
| SEC-APR-04  | Approval             | SR-04        | MOD-010                            | TH-04               | ST-15               |
| SEC-APR-05  | Approval             | SR-04        | MOD-010                            | TH-32               | ST-15               |
| SEC-APR-06  | Approval             | SR-04        | MOD-003, MOD-010                   | TH-07               | ST-24               |
| SEC-APR-07  | Approval             | SR-08        | MOD-010, MOD-016                   | TH-08               | ST-21               |
| SEC-DAT-01  | Data protection      | SR-06        | MOD-008, MOD-004                   | TH-11               | ST-17               |
| SEC-DAT-02  | Data protection      | SR-06, SR-10 | MOD-007, MOD-013, MOD-003          | TH-14               | ST-27               |
| SEC-DAT-03  | Data protection      | SR-05        | MOD-005, MOD-012, MOD-017          | TH-17, TH-33        | ST-17, ST-18        |
| SEC-DAT-04  | Data protection      | SR-14        | MOD-011, MOD-012                   | TH-10               | ST-04               |
| SEC-DAT-05  | Data protection      | SR-08        | MOD-012, MOD-016                   | TH-35               | ST-21               |
| SEC-DAT-06  | Data protection      | SR-11        | MOD-012, MOD-016                   | TH-15               | ST-26               |
| SEC-DAT-07  | Data protection      | SR-11        | MOD-012                            | TH-35               | ST-26               |
| SEC-DAT-08  | Data protection      | SR-10        | MOD-007, MOD-003, MOD-013          | TH-14, TH-15        | ST-27               |
| SEC-MEM-01  | Memory and knowledge | SR-11, SR-05 | MOD-012                            | TH-33               | ST-18, ST-26        |
| SEC-MEM-02  | Memory and knowledge | SR-06        | MOD-012, MOD-002                   | TH-33               | ST-18               |
| SEC-MEM-03  | Memory and knowledge | SR-07        | MOD-012                            | TH-33               | ST-18               |
| SEC-MEM-04  | Memory and knowledge | SR-07, SR-14 | MOD-011                            | TH-29, TH-34        | ST-13               |
| SEC-MEM-05  | Memory and knowledge | SR-08        | MOD-011                            | TH-34               | ST-13               |
| SEC-MEM-06  | Memory and knowledge | SR-14        | MOD-001                            | TH-35               | ST-05               |
| SEC-API-01  | API and tool         | SR-01, SR-02 | MOD-006                            | TH-01, TH-05        | ST-01, ST-14        |
| SEC-API-02  | API and tool         | SR-06        | MOD-009                            | TH-11               | ST-17               |
| SEC-API-03  | API and tool         | SR-09        | MOD-016                            | TH-19               | ST-20               |
| SEC-API-04  | API and tool         | SR-04, SR-10 | MOD-010, MOD-007                   | TH-04, TH-01        | ST-15               |
| SEC-API-05  | API and tool         | SR-15        | MOD-009                            | TH-31               | ST-16               |
| SEC-API-06  | API and tool         | SR-15        | MOD-009                            | TH-31               | ST-16, ST-25        |
| SEC-API-07  | API and tool         | SR-06        | MOD-006, MOD-007                   | TH-12, TH-16        | ST-17               |
| SEC-API-09  | API and tool         | SR-09        | MOD-007, MOD-002                   | TH-21               | ST-25               |
| SEC-API-08  | API and tool         | SR-04        | MOD-008, MOD-009                   | TH-05, TH-09        | ST-14, ST-22        |
| SEC-AUD-01  | Audit                | SR-08        | MOD-016                            | TH-08, TH-06        | ST-21               |
| SEC-AUD-02  | Audit                | SR-08        | MOD-016                            | TH-06, TH-16        | ST-21               |
| SEC-AUD-03  | Audit                | SR-09        | MOD-016                            | TH-06               | ST-25, ST-21        |
| SEC-AUD-04  | Audit                | SR-08        | MOD-016                            | TH-06               | ST-21               |
| SEC-AUD-05  | Audit                | SR-08        | MOD-016                            | TH-06               | ST-21               |
| SEC-AUD-06  | Audit                | SR-11        | MOD-016                            | TH-06               | ST-21               |
| SEC-INC-01  | Incident             | SR-09        | MOD-016                            | TH-19, TH-38        | ST-30               |
| SEC-INC-02  | Incident             | SR-08        | MOD-016                            | TH-08               | ST-30               |
| SEC-INC-03  | Incident             | SR-08        | MOD-016                            | TH-06               | ST-21, ST-30        |
| SEC-INC-04  | Incident             | SR-09        | MOD-017                            | TH-19               | ST-30               |

## Coverage checks

- Security requirements: 82; each links to a threat and a test: True.
- Product SR requirements referenced: 15 of 15 (missing: none).
- Unknown threat references: none; unknown test references: none.
- Threats referenced by at least one SEC requirement: 38 of 38 (unreferenced: none).
- Threats covered by at least one test: 38 of 38 (untested: none).
- Critical and High threats without a test: none.
- Tests not referenced by any SEC requirement: none.
