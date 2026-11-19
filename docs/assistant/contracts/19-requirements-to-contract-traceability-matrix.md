# 19 Requirements-to-Contract Traceability Matrix

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

Chain: functional requirement (`prs/04`) to API, data, event and workflow contracts to test kind (`18`). Test layers from the requirement are kept.

| FR        | Release | API and workflow contracts     | Data contracts                 | Events                   | Test layers |
| --------- | ------- | ------------------------------ | ------------------------------ | ------------------------ | ----------- |
| FR-CNV-01 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV          |
| FR-CNV-02 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV,UT       |
| FR-CNV-03 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | IT,EV       |
| FR-CNV-04 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV          |
| FR-CNV-05 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | UT,EV       |
| FR-CNV-06 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV,IT       |
| FR-CNV-07 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV          |
| FR-CNV-08 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | IT,UX       |
| FR-CNV-09 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV          |
| FR-CNV-10 | MVP     | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV          |
| FR-CNV-11 | R1      | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | IT,SEC      |
| FR-CNV-12 | R2      | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | EV          |
| FR-CNV-13 | R1      | API-A2, API-C1, API-C2         | ADC-03, ADC-04                 | EV-A02                   | UT,UX       |
| FR-TXT-01 | MVP     | API-A2                         | ADC-03                         | -                        | UX,IT       |
| FR-TXT-02 | MVP     | API-A2                         | ADC-03                         | -                        | EV,UX       |
| FR-TXT-03 | MVP     | API-A2                         | ADC-03                         | -                        | SEC         |
| FR-TXT-04 | MVP     | API-A2                         | ADC-03                         | -                        | UX,IT       |
| FR-TXT-05 | R1      | API-A2                         | ADC-03                         | -                        | UX          |
| FR-TXT-06 | R1      | API-A2                         | ADC-03                         | -                        | IT          |
| FR-VOI-01 | MVP     | API-A2                         | ADC-03                         | -                        | UX          |
| FR-VOI-02 | MVP     | API-A2                         | ADC-03                         | -                        | UX          |
| FR-VOI-03 | MVP     | API-A2                         | ADC-03                         | -                        | UT,UX       |
| FR-VOI-04 | MVP     | API-A2                         | ADC-03                         | -                        | UT,EV       |
| FR-VOI-05 | MVP     | API-A2                         | ADC-03                         | -                        | UX          |
| FR-VOI-06 | MVP     | API-A2                         | ADC-03                         | -                        | UX          |
| FR-VOI-07 | R1      | API-A2                         | ADC-03                         | -                        | UX          |
| FR-VOI-08 | R1      | API-A2                         | ADC-03                         | -                        | UX,SEC      |
| FR-VOI-09 | R2      | API-A2                         | ADC-03                         | -                        | UX,SEC      |
| FR-VOI-10 | MVP     | API-A2                         | ADC-03                         | -                        | UT,EV       |
| FR-VOI-11 | MVP     | API-A2                         | ADC-03                         | -                        | UX          |
| FR-VIS-01 | MVP     | none (interface only)          | none                           | -                        | UX          |
| FR-VIS-02 | MVP     | none (interface only)          | none                           | -                        | UX          |
| FR-VIS-03 | MVP     | none (interface only)          | none                           | -                        | UX          |
| FR-VIS-04 | MVP     | none (interface only)          | none                           | -                        | UX          |
| FR-VIS-05 | R1      | none (interface only)          | none                           | -                        | UX          |
| FR-VIS-06 | R1      | none (interface only)          | none                           | -                        | UX          |
| FR-VIS-07 | ADV     | none (interface only)          | none                           | -                        | UX,PERF     |
| FR-VIS-08 | ADV     | none (interface only)          | none                           | -                        | UX,SEC      |
| FR-VIS-09 | FUT     | none (interface only)          | none                           | -                        | UX          |
| FR-MMD-01 | R1      | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | IT,EV       |
| FR-MMD-02 | R1      | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | IT          |
| FR-MMD-03 | R2      | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | IT          |
| FR-MMD-04 | R2      | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | EV          |
| FR-MMD-05 | R2      | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | IT          |
| FR-MMD-06 | R1      | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | EV,SEC      |
| FR-MMD-07 | MVP     | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | UT,EV       |
| FR-MMD-08 | FUT     | API-D2, WF-02, WF-03           | ADC-04, ADC-08                 | -                        | UX          |
| FR-APP-01 | MVP     | API-B2                         | ADC-04                         | -                        | UT          |
| FR-APP-02 | MVP     | API-B2                         | ADC-04                         | -                        | UT,EV       |
| FR-APP-03 | MVP     | API-B2                         | ADC-04                         | -                        | UT          |
| FR-APP-04 | MVP     | API-B2                         | ADC-04                         | -                        | UT,EV       |
| FR-APP-05 | MVP     | API-B2                         | ADC-04                         | -                        | UT          |
| FR-CTX-01 | MVP     | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | SEC         |
| FR-CTX-02 | MVP     | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | IT          |
| FR-CTX-03 | MVP     | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | UT          |
| FR-CTX-04 | R1      | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | UT,SEC      |
| FR-CTX-05 | MVP     | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | IT,EV       |
| FR-CTX-06 | R1      | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | UT          |
| FR-CTX-07 | MVP     | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | IT,SEC      |
| FR-CTX-08 | R1      | API-B1 to API-B5               | ADC-01, ADC-04                 | -                        | UT          |
| FR-MEM-01 | MVP     | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | UT          |
| FR-MEM-02 | R1      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | IT          |
| FR-MEM-03 | R1      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | IT          |
| FR-MEM-04 | R2      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | IT          |
| FR-MEM-05 | R1      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | IT          |
| FR-MEM-06 | R1      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | IT,SEC      |
| FR-MEM-07 | R1      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | UT,EV       |
| FR-MEM-08 | R1      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | EV          |
| FR-MEM-09 | R1      | API-C4, API-C5, API-A3, API-A4 | ADC-02, ADC-05, ADC-06         | EV-A01                   | EV,SEC      |
| FR-BIZ-01 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT,EV       |
| FR-BIZ-02 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-03 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-04 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-05 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-06 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-07 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-08 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT,EV       |
| FR-BIZ-09 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-10 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT,SEC      |
| FR-BIZ-11 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-12 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-13 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-14 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-15 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-16 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-17 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-18 | MVP     | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-19 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT,SEC      |
| FR-BIZ-20 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-21 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT,EV       |
| FR-BIZ-22 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | IT          |
| FR-BIZ-23 | R1      | API-B3, business matrix rows   | ADC-04                         | -                        | EV          |
| FR-ACT-01 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | UT          |
| FR-ACT-02 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | IT          |
| FR-ACT-03 | R1      | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | IT          |
| FR-ACT-04 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | UT,EV       |
| FR-ACT-05 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | IT,SEC      |
| FR-ACT-06 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | IT          |
| FR-ACT-07 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | IT          |
| FR-ACT-08 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | UT          |
| FR-ACT-09 | R1      | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | IT          |
| FR-ACT-10 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | EV,SEC      |
| FR-ACT-11 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | EV,SEC      |
| FR-ACT-12 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | UT          |
| FR-ACT-13 | MVP     | API-D1 to API-D7               | ADC-07, ADC-08, ADC-09, ADC-10 | EV-A03 to EV-A07         | IT          |
| FR-VER-01 | MVP     | API-D7                         | ADC-09                         | EV-A06, EV-A07           | IT          |
| FR-VER-02 | MVP     | API-D7                         | ADC-09                         | EV-A06, EV-A07           | IT          |
| FR-VER-03 | R1      | API-D7                         | ADC-09                         | EV-A06, EV-A07           | IT          |
| FR-VER-04 | R1      | API-D7                         | ADC-09                         | EV-A06, EV-A07           | EV          |
| FR-PRO-01 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-02 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-03 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-04 | R2      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-05 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-06 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-07 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-08 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT          |
| FR-PRO-09 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT,UX       |
| FR-PRO-10 | R1      | API-C6, WF-04, WF-05           | ADC-14                         | EV-B01 to EV-B06, EV-A08 | IT,SEC      |
| FR-LNG-01 | MVP     | API-A2                         | ADC-03                         | -                        | EV          |
| FR-LNG-02 | MVP     | API-A2                         | ADC-03                         | -                        | EV,UT       |
| FR-LNG-03 | MVP     | API-A2                         | ADC-03                         | -                        | UT,EV       |
| FR-LNG-04 | MVP     | API-A2                         | ADC-03                         | -                        | UT,EV       |
| FR-LNG-05 | MVP     | API-A2                         | ADC-03                         | -                        | EV          |
| FR-LNG-06 | MVP     | API-A2                         | ADC-03                         | -                        | UT          |
| FR-UX-01  | MVP     | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX          |
| FR-UX-02  | MVP     | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX          |
| FR-UX-03  | MVP     | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX          |
| FR-UX-04  | MVP     | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX,IT       |
| FR-UX-05  | MVP     | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX          |
| FR-UX-06  | MVP     | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX          |
| FR-UX-07  | R1      | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX,IT       |
| FR-UX-08  | MVP     | API-A1 to API-A6               | ADC-01, ADC-05                 | -                        | UX          |
| FR-GOV-01 | MVP     | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | IT          |
| FR-GOV-02 | MVP     | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | IT          |
| FR-GOV-03 | R1      | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | IT          |
| FR-GOV-04 | MVP     | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | SEC         |
| FR-GOV-05 | MVP     | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | IT          |
| FR-GOV-06 | R1      | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | IT,PERF     |
| FR-GOV-07 | MVP     | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | EV          |
| FR-GOV-08 | R1      | API-E1 to API-E5               | ADC-10, ADC-11, ADC-13         | EV-A02, EV-A05           | MAN         |

## Coverage

- Functional requirements: 141; with at least one API, workflow or data contract: 132; interface-only requirements with no data contract: 9 (FR-VIS-01, FR-VIS-02, FR-VIS-03 and others of area VIS).
- Data contracts referenced: all 14 appear in the table or in `03`.
- APIs: 29; each has contract tests and acceptance criteria in `05`.
- Events: 9 business mappings (7 verified, 2 gaps) and 9 assistant events.
