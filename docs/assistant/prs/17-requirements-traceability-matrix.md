# 17 Requirements Traceability Matrix

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

Chain: product objective (PO) to persona (PE) to functional requirement (FR) to existing module and existing use case to security requirement (SR) to use case (AUC) to test layer to acceptance criterion (the FR's own acceptance statement, ID `AC-<FR id>`). Test layers: UT unit, IT integration with real database isolation, EV assistant evaluation, SEC security and isolation, UX manual device and accessibility, PERF measurement, MAN manual drill.

| Objective | FR        | Personas                | Modules         | Existing UC | Security          | Use cases     | Test    | Acceptance ID | Release |
| --------- | --------- | ----------------------- | --------------- | ----------- | ----------------- | ------------- | ------- | ------------- | ------- |
| PO-01     | FR-CNV-01 | ALL                     | M15             | -           | SR-06             | AUC-01,AUC-12 | EV      | AC-FR-CNV-01  | MVP     |
| PO-01     | FR-CNV-02 | ALL                     | M15             | -           | SR-04             | AUC-09,AUC-10 | EV,UT   | AC-FR-CNV-02  | MVP     |
| PO-01     | FR-CNV-03 | ALL                     | M04,M07,M08,M03 | -           | SR-01,SR-12       | AUC-03,AUC-13 | IT,EV   | AC-FR-CNV-03  | MVP     |
| PO-01     | FR-CNV-04 | ALL                     | M08,M04         | -           | SR-04             | AUC-13        | EV      | AC-FR-CNV-04  | MVP     |
| PO-01     | FR-CNV-05 | ALL                     | M15             | UC-249      | SR-14             | AUC-01,AUC-11 | UT,EV   | AC-FR-CNV-05  | MVP     |
| PO-01     | FR-CNV-06 | ALL                     | M13,M15         | -           | SR-06             | AUC-01,AUC-11 | EV,IT   | AC-FR-CNV-06  | MVP     |
| PO-01     | FR-CNV-07 | ALL                     | M15             | -           | SR-07             | AUC-14        | EV      | AC-FR-CNV-07  | MVP     |
| PO-01     | FR-CNV-08 | ALL                     | M15             | -           | SR-09             | AUC-15        | IT,UX   | AC-FR-CNV-08  | MVP     |
| PO-01     | FR-CNV-09 | ALL                     | M15             | -           | SR-04             | AUC-14        | EV      | AC-FR-CNV-09  | MVP     |
| PO-01     | FR-CNV-10 | ALL                     | M15             | -           | SR-06             | AUC-12        | EV      | AC-FR-CNV-10  | MVP     |
| PO-01     | FR-CNV-11 | ALL                     | M15             | -           | SR-11,SR-14       | AUC-24        | IT,SEC  | AC-FR-CNV-11  | R1      |
| PO-01     | FR-CNV-12 | ALL                     | M15             | -           | SR-11             | AUC-24        | EV      | AC-FR-CNV-12  | R2      |
| PO-01     | FR-CNV-13 | ALL                     | M02,M15         | -           | SR-02             | AUC-07        | UT,UX   | AC-FR-CNV-13  | R1      |
| PO-02     | FR-TXT-01 | ALL                     | M15             | UC-249      | SR-09             | AUC-01        | UX,IT   | AC-FR-TXT-01  | MVP     |
| PO-02     | FR-TXT-02 | ALL                     | M15             | -           | SR-13             | AUC-01        | EV,UX   | AC-FR-TXT-02  | MVP     |
| PO-02     | FR-TXT-03 | ALL                     | M15             | -           | SR-13             | AUC-14        | SEC     | AC-FR-TXT-03  | MVP     |
| PO-02     | FR-TXT-04 | ALL                     | M15             | -           | SR-09             | AUC-15        | UX,IT   | AC-FR-TXT-04  | MVP     |
| PO-02     | FR-TXT-05 | ALL                     | M13             | -           | SR-06             | AUC-22        | UX      | AC-FR-TXT-05  | R1      |
| PO-02     | FR-TXT-06 | ALL                     | M15             | -           | SR-08             | AUC-22        | IT      | AC-FR-TXT-06  | R1      |
| PO-02     | FR-VOI-01 | ALL                     | M15             | UC-265      | SR-10             | AUC-12        | UX      | AC-FR-VOI-01  | MVP     |
| PO-02     | FR-VOI-02 | ALL                     | M15             | -           | SR-10             | AUC-12        | UX      | AC-FR-VOI-02  | MVP     |
| PO-02     | FR-VOI-03 | ALL                     | M15             | -           | SR-09             | AUC-12        | UT,UX   | AC-FR-VOI-03  | MVP     |
| PO-02     | FR-VOI-04 | ALL                     | M15,M07,M09     | -           | SR-04             | AUC-10,AUC-12 | UT,EV   | AC-FR-VOI-04  | MVP     |
| PO-02     | FR-VOI-05 | ALL                     | M15             | UC-265      | SR-10             | AUC-12        | UX      | AC-FR-VOI-05  | MVP     |
| PO-02     | FR-VOI-06 | ALL                     | M15             | -           | SR-10             | AUC-15        | UX      | AC-FR-VOI-06  | MVP     |
| PO-02     | FR-VOI-07 | ALL                     | M15             | -           | SR-11             | AUC-12        | UX      | AC-FR-VOI-07  | R1      |
| PO-02     | FR-VOI-08 | ALL                     | M15             | -           | SR-10             | AUC-25        | UX,SEC  | AC-FR-VOI-08  | R1      |
| PO-02     | FR-VOI-09 | ALL                     | M15             | -           | SR-10             | AUC-25        | UX,SEC  | AC-FR-VOI-09  | R2      |
| PO-02     | FR-VOI-10 | ALL                     | M15             | -           | SR-04             | AUC-10        | UT,EV   | AC-FR-VOI-10  | MVP     |
| PO-02     | FR-VOI-11 | ALL                     | M15             | -           | SR-10             | AUC-12        | UX      | AC-FR-VOI-11  | MVP     |
| PO-02     | FR-VIS-01 | ALL                     | M15             | -           | SR-02             | AUC-07        | UX      | AC-FR-VIS-01  | MVP     |
| PO-02     | FR-VIS-02 | ALL                     | M15             | -           | SR-02             | AUC-08        | UX      | AC-FR-VIS-02  | MVP     |
| PO-02     | FR-VIS-03 | ALL                     | M15             | -           | SR-13             | AUC-12        | UX      | AC-FR-VIS-03  | MVP     |
| PO-02     | FR-VIS-04 | ALL                     | M15             | -           | SR-13             | AUC-12        | UX      | AC-FR-VIS-04  | MVP     |
| PO-02     | FR-VIS-05 | ALL                     | M15             | -           | SR-11             | AUC-07        | UX      | AC-FR-VIS-05  | R1      |
| PO-02     | FR-VIS-06 | ALL                     | M15             | -           | SR-13             | AUC-01        | UX      | AC-FR-VIS-06  | R1      |
| PO-02     | FR-VIS-07 | ALL                     | M15             | -           | SR-13             | AUC-12        | UX,PERF | AC-FR-VIS-07  | ADV     |
| PO-02     | FR-VIS-08 | ALL                     | M15             | -           | SR-10             | AUC-17        | UX,SEC  | AC-FR-VIS-08  | ADV     |
| PO-02     | FR-VIS-09 | ALL                     | M15             | -           | SR-10             | -             | UX      | AC-FR-VIS-09  | FUT     |
| PO-08     | FR-MMD-01 | PE-05,PE-08             | M06,M15         | UC-266      | SR-04,SR-07       | AUC-17        | IT,EV   | AC-FR-MMD-01  | R1      |
| PO-08     | FR-MMD-02 | PE-07,PE-08             | M04,M15         | -           | SR-07             | AUC-17        | IT      | AC-FR-MMD-02  | R1      |
| PO-08     | FR-MMD-03 | PE-03,PE-07             | M05,M15         | -           | SR-06             | AUC-17        | IT      | AC-FR-MMD-03  | R2      |
| PO-08     | FR-MMD-04 | PE-11                   | M08,M15         | -           | SR-04             | AUC-20        | EV      | AC-FR-MMD-04  | R2      |
| PO-08     | FR-MMD-05 | PE-05                   | M15             | -           | SR-04             | AUC-17        | IT      | AC-FR-MMD-05  | R2      |
| PO-08     | FR-MMD-06 | ALL                     | M15             | -           | SR-07             | AUC-17        | EV,SEC  | AC-FR-MMD-06  | R1      |
| PO-08     | FR-MMD-07 | ALL                     | M15             | -           | SR-05             | AUC-08        | UT,EV   | AC-FR-MMD-07  | MVP     |
| PO-08     | FR-MMD-08 | ALL                     | M15             | -           | SR-10             | -             | UX      | AC-FR-MMD-08  | FUT     |
| PO-04     | FR-APP-01 | ALL                     | M15             | -           | SR-05,SR-07       | AUC-07,AUC-08 | UT      | AC-FR-APP-01  | MVP     |
| PO-04     | FR-APP-02 | ALL                     | M02,M15         | -           | SR-02             | AUC-07,AUC-14 | UT,EV   | AC-FR-APP-02  | MVP     |
| PO-04     | FR-APP-03 | ALL                     | M02,M15         | -           | SR-02             | AUC-07        | UT      | AC-FR-APP-03  | MVP     |
| PO-04     | FR-APP-04 | ALL                     | M15             | -           | SR-05             | AUC-08        | UT,EV   | AC-FR-APP-04  | MVP     |
| PO-04     | FR-APP-05 | ALL                     | M15             | -           | SR-02             | AUC-07        | UT      | AC-FR-APP-05  | MVP     |
| PO-03     | FR-CTX-01 | ALL                     | M02,M01         | -           | SR-01             | AUC-14        | SEC     | AC-FR-CTX-01  | MVP     |
| PO-03     | FR-CTX-02 | ALL                     | M03,M02         | -           | SR-12             | AUC-03        | IT      | AC-FR-CTX-02  | MVP     |
| PO-03     | FR-CTX-03 | ALL                     | M01             | -           | SR-02             | AUC-14        | UT      | AC-FR-CTX-03  | MVP     |
| PO-03     | FR-CTX-04 | ALL                     | M15             | -           | SR-07             | AUC-11        | UT,SEC  | AC-FR-CTX-04  | R1      |
| PO-03     | FR-CTX-05 | ALL                     | M13             | -           | SR-06,SR-12       | AUC-01,AUC-11 | IT,EV   | AC-FR-CTX-05  | MVP     |
| PO-03     | FR-CTX-06 | ALL                     | M15             | -           | SR-07             | AUC-11        | UT      | AC-FR-CTX-06  | R1      |
| PO-03     | FR-CTX-07 | ALL                     | M13,M08,M12     | -           | SR-06             | AUC-03        | IT,SEC  | AC-FR-CTX-07  | MVP     |
| PO-03     | FR-CTX-08 | PE-08,PE-07             | M06,M15         | -           | SR-04             | AUC-16        | UT      | AC-FR-CTX-08  | R1      |
| PO-09     | FR-MEM-01 | ALL                     | M15             | -           | SR-14             | AUC-01        | UT      | AC-FR-MEM-01  | MVP     |
| PO-09     | FR-MEM-02 | ALL                     | M15             | -           | SR-11             | AUC-24        | IT      | AC-FR-MEM-02  | R1      |
| PO-09     | FR-MEM-03 | ALL                     | M15             | -           | SR-11             | AUC-19        | IT      | AC-FR-MEM-03  | R1      |
| PO-09     | FR-MEM-04 | ALL                     | M15             | -           | SR-11             | AUC-19        | IT      | AC-FR-MEM-04  | R2      |
| PO-09     | FR-MEM-05 | ALL                     | M15             | -           | SR-11             | AUC-19        | IT      | AC-FR-MEM-05  | R1      |
| PO-09     | FR-MEM-06 | ALL                     | M15             | -           | SR-11,SR-14       | AUC-24        | IT,SEC  | AC-FR-MEM-06  | R1      |
| PO-09     | FR-MEM-07 | ALL                     | M15             | -           | SR-05,SR-11       | AUC-19        | UT,EV   | AC-FR-MEM-07  | R1      |
| PO-09     | FR-MEM-08 | ALL                     | M15             | -           | SR-06             | AUC-19        | EV      | AC-FR-MEM-08  | R1      |
| PO-09     | FR-MEM-09 | ALL                     | M15             | -           | SR-07             | AUC-19        | EV,SEC  | AC-FR-MEM-09  | R1      |
| PO-05     | FR-BIZ-01 | PE-01,PE-02,PE-03,PE-05 | M07,M13         | -           | SR-12             | AUC-01        | IT,EV   | AC-FR-BIZ-01  | MVP     |
| PO-05     | FR-BIZ-02 | PE-01,PE-03,PE-05,PE-09 | M07             | -           | SR-12             | AUC-01        | IT      | AC-FR-BIZ-02  | MVP     |
| PO-05     | FR-BIZ-03 | PE-01,PE-03             | M07,M13         | -           | SR-12             | AUC-22        | IT      | AC-FR-BIZ-03  | R1      |
| PO-05     | FR-BIZ-04 | PE-05,PE-08             | M06             | -           | SR-12             | AUC-04        | IT      | AC-FR-BIZ-04  | MVP     |
| PO-05     | FR-BIZ-05 | PE-08,PE-07             | M06             | -           | SR-12             | AUC-16        | IT      | AC-FR-BIZ-05  | R1      |
| PO-05     | FR-BIZ-06 | PE-03,PE-07,PE-09       | M05             | -           | SR-12             | AUC-02        | IT      | AC-FR-BIZ-06  | MVP     |
| PO-06     | FR-BIZ-07 | PE-03,PE-07             | M05,M15         | UC-263      | SR-12             | AUC-05        | IT      | AC-FR-BIZ-07  | MVP     |
| PO-06     | FR-BIZ-08 | PE-07,PE-08             | M05,M15         | UC-249      | SR-12             | AUC-06        | IT,EV   | AC-FR-BIZ-08  | MVP     |
| PO-06     | FR-BIZ-09 | PE-03,PE-07             | M05,M15         | -           | SR-12             | AUC-11        | IT      | AC-FR-BIZ-09  | MVP     |
| PO-05     | FR-BIZ-10 | PE-01,PE-03,PE-09,PE-11 | M08             | -           | SR-06,SR-12       | AUC-03        | IT,SEC  | AC-FR-BIZ-10  | MVP     |
| PO-05     | FR-BIZ-11 | PE-01,PE-03,PE-05       | M09             | -           | SR-12             | AUC-04        | IT      | AC-FR-BIZ-11  | MVP     |
| PO-06     | FR-BIZ-12 | PE-03,PE-05             | M09,M15         | -           | SR-06             | AUC-04        | IT      | AC-FR-BIZ-12  | R1      |
| PO-05     | FR-BIZ-13 | PE-05,PE-08             | M06             | -           | SR-12             | AUC-04        | IT      | AC-FR-BIZ-13  | R1      |
| PO-06     | FR-BIZ-14 | PE-08                   | M06,M15         | -           | SR-12             | AUC-06        | IT      | AC-FR-BIZ-14  | R1      |
| PO-05     | FR-BIZ-15 | PE-01,PE-05             | M10,M13         | -           | SR-12             | AUC-01        | IT      | AC-FR-BIZ-15  | MVP     |
| PO-05     | FR-BIZ-16 | PE-05                   | M11             | -           | SR-12             | AUC-22        | IT      | AC-FR-BIZ-16  | R1      |
| PO-05     | FR-BIZ-17 | PE-05,PE-03             | M09             | -           | SR-06,SR-12       | AUC-04        | IT      | AC-FR-BIZ-17  | R1      |
| PO-05     | FR-BIZ-18 | ALL                     | M13,M15         | -           | SR-12             | AUC-18        | IT      | AC-FR-BIZ-18  | MVP     |
| PO-05     | FR-BIZ-19 | PE-11                   | M12             | -           | SR-06             | AUC-22        | IT,SEC  | AC-FR-BIZ-19  | R1      |
| PO-05     | FR-BIZ-20 | PE-01,PE-02             | M13,M15         | -           | SR-12             | AUC-23        | IT      | AC-FR-BIZ-20  | R1      |
| PO-06     | FR-BIZ-21 | PE-01,PE-02             | M13,M15         | -           | SR-06             | AUC-22        | IT,EV   | AC-FR-BIZ-21  | R1      |
| PO-06     | FR-BIZ-22 | PE-07,PE-08             | M15             | -           | SR-12             | AUC-11        | IT      | AC-FR-BIZ-22  | R1      |
| PO-05     | FR-BIZ-23 | ALL                     | M15             | -           | SR-07             | AUC-20        | EV      | AC-FR-BIZ-23  | R1      |
| PO-07     | FR-ACT-01 | ALL                     | M15             | -           | SR-04             | AUC-09,AUC-10 | UT      | AC-FR-ACT-01  | MVP     |
| PO-07     | FR-ACT-02 | ALL                     | M02             | -           | SR-02             | AUC-14        | IT      | AC-FR-ACT-02  | MVP     |
| PO-07     | FR-ACT-03 | PE-05,PE-07,PE-08       | M06,M10,M14     | -           | SR-04             | AUC-16,AUC-21 | IT      | AC-FR-ACT-03  | R1      |
| PO-07     | FR-ACT-04 | ALL                     | M15             | -           | SR-04             | AUC-09,AUC-10 | UT,EV   | AC-FR-ACT-04  | MVP     |
| PO-07     | FR-ACT-05 | ALL                     | M15             | UC-269      | SR-03,SR-04,SR-15 | AUC-10        | IT,SEC  | AC-FR-ACT-05  | MVP     |
| PO-07     | FR-ACT-06 | ALL                     | M02             | -           | SR-03             | AUC-10        | IT      | AC-FR-ACT-06  | MVP     |
| PO-07     | FR-ACT-07 | ALL                     | M15             | -           | SR-15             | AUC-10        | IT      | AC-FR-ACT-07  | MVP     |
| PO-07     | FR-ACT-08 | ALL                     | M15             | -           | SR-04             | AUC-09        | UT      | AC-FR-ACT-08  | MVP     |
| PO-07     | FR-ACT-09 | PE-01,PE-05             | M15             | UC-269      | SR-04             | AUC-26        | IT      | AC-FR-ACT-09  | R1      |
| PO-07     | FR-ACT-10 | ALL                     | M10,M11,M12     | -           | SR-04             | AUC-14        | EV,SEC  | AC-FR-ACT-10  | MVP     |
| PO-07     | FR-ACT-11 | ALL                     | M15             | -           | SR-07             | AUC-14        | EV,SEC  | AC-FR-ACT-11  | MVP     |
| PO-07     | FR-ACT-12 | ALL                     | M15             | -           | SR-09             | AUC-15        | UT      | AC-FR-ACT-12  | MVP     |
| PO-07     | FR-ACT-13 | ALL                     | M15             | -           | SR-08             | AUC-10        | IT      | AC-FR-ACT-13  | MVP     |
| PO-11     | FR-VER-01 | ALL                     | M15             | -           | SR-08             | AUC-10        | IT      | AC-FR-VER-01  | MVP     |
| PO-11     | FR-VER-02 | ALL                     | M15             | -           | SR-15             | AUC-10        | IT      | AC-FR-VER-02  | MVP     |
| PO-11     | FR-VER-03 | PE-01,PE-03             | M15             | -           | SR-08             | AUC-26        | IT      | AC-FR-VER-03  | R1      |
| PO-11     | FR-VER-04 | ALL                     | M15             | -           | SR-04             | AUC-10        | EV      | AC-FR-VER-04  | R1      |
| PO-10     | FR-PRO-01 | PE-03,PE-07,PE-08       | M05,M15         | -           | SR-12             | AUC-18        | IT      | AC-FR-PRO-01  | R1      |
| PO-10     | FR-PRO-02 | PE-03,PE-05             | M09,M15         | -           | SR-12             | AUC-18        | IT      | AC-FR-PRO-02  | R1      |
| PO-10     | FR-PRO-03 | PE-01,PE-03             | M07,M15         | -           | SR-12             | AUC-18        | IT      | AC-FR-PRO-03  | R1      |
| PO-10     | FR-PRO-04 | PE-08                   | M06             | -           | SR-12             | AUC-18        | IT      | AC-FR-PRO-04  | R2      |
| PO-10     | FR-PRO-05 | PE-03,PE-07             | M05,M15         | -           | SR-12             | AUC-18        | IT      | AC-FR-PRO-05  | R1      |
| PO-10     | FR-PRO-06 | PE-01,PE-05             | M15             | -           | SR-12             | AUC-18        | IT      | AC-FR-PRO-06  | R1      |
| PO-10     | FR-PRO-07 | PE-02,PE-05             | M11,M16         | -           | SR-12             | AUC-18        | IT      | AC-FR-PRO-07  | R1      |
| PO-10     | FR-PRO-08 | PE-01,PE-03             | M15             | -           | SR-12             | AUC-26        | IT      | AC-FR-PRO-08  | R1      |
| PO-10     | FR-PRO-09 | ALL                     | M15             | -           | SR-11             | AUC-18        | IT,UX   | AC-FR-PRO-09  | R1      |
| PO-10     | FR-PRO-10 | ALL                     | M15             | -           | SR-03,SR-12       | AUC-18        | IT,SEC  | AC-FR-PRO-10  | R1      |
| PO-01     | FR-LNG-01 | ALL                     | M15             | -           | SR-06             | AUC-12        | EV      | AC-FR-LNG-01  | MVP     |
| PO-01     | FR-LNG-02 | ALL                     | M15             | -           | SR-06             | AUC-12        | EV,UT   | AC-FR-LNG-02  | MVP     |
| PO-01     | FR-LNG-03 | ALL                     | M15             | UC-265      | SR-06             | AUC-12        | UT,EV   | AC-FR-LNG-03  | MVP     |
| PO-01     | FR-LNG-04 | ALL                     | M04,M15         | UC-264      | SR-06             | AUC-03        | UT,EV   | AC-FR-LNG-04  | MVP     |
| PO-01     | FR-LNG-05 | ALL                     | M15             | -           | SR-06             | AUC-15        | EV      | AC-FR-LNG-05  | MVP     |
| PO-01     | FR-LNG-06 | ALL                     | M15             | -           | SR-06             | AUC-12        | UT      | AC-FR-LNG-06  | MVP     |
| PO-02     | FR-UX-01  | ALL                     | M15             | -           | SR-10             | AUC-07        | UX      | AC-FR-UX-01   | MVP     |
| PO-02     | FR-UX-02  | ALL                     | M15             | -           | SR-13             | AUC-01        | UX      | AC-FR-UX-02   | MVP     |
| PO-02     | FR-UX-03  | ALL                     | M15             | -           | SR-08             | AUC-10        | UX      | AC-FR-UX-03   | MVP     |
| PO-02     | FR-UX-04  | ALL                     | M02             | -           | SR-02             | AUC-14        | UX,IT   | AC-FR-UX-04   | MVP     |
| PO-02     | FR-UX-05  | ALL                     | M15             | -           | SR-13             | AUC-12        | UX      | AC-FR-UX-05   | MVP     |
| PO-02     | FR-UX-06  | ALL                     | M15             | -           | SR-13             | AUC-12        | UX      | AC-FR-UX-06   | MVP     |
| PO-02     | FR-UX-07  | ALL                     | M15             | -           | SR-11             | AUC-24        | UX,IT   | AC-FR-UX-07   | R1      |
| PO-02     | FR-UX-08  | ALL                     | M15             | -           | SR-13             | AUC-07        | UX      | AC-FR-UX-08   | MVP     |
| PO-12     | FR-GOV-01 | PE-01,PE-02             | M15,M01         | UC-270      | SR-09             | AUC-15        | IT      | AC-FR-GOV-01  | MVP     |
| PO-12     | FR-GOV-02 | PE-01,PE-02             | M15             | UC-390      | SR-08             | AUC-10        | IT      | AC-FR-GOV-02  | MVP     |
| PO-12     | FR-GOV-03 | PE-01,PE-02             | M15             | -           | SR-08             | AUC-26        | IT      | AC-FR-GOV-03  | R1      |
| PO-12     | FR-GOV-04 | ALL                     | M15             | -           | SR-14             | AUC-14        | SEC     | AC-FR-GOV-04  | MVP     |
| PO-12     | FR-GOV-05 | PE-01,PE-02             | M02             | -           | SR-02             | AUC-14        | IT      | AC-FR-GOV-05  | MVP     |
| PO-12     | FR-GOV-06 | PE-01,PE-02             | M15             | -           | SR-09             | AUC-15        | IT,PERF | AC-FR-GOV-06  | R1      |
| PO-12     | FR-GOV-07 | PE-01,PE-02             | M15             | -           | SR-08             | AUC-15        | EV      | AC-FR-GOV-07  | MVP     |
| PO-12     | FR-GOV-08 | PE-01,PE-02             | M15             | -           | SR-09             | AUC-15        | MAN     | AC-FR-GOV-08  | R1      |

## Coverage checks (computed when this file was generated)

- Requirements with a test layer: 141 of 141.
- Objectives covered by at least one requirement: 12 of 12.
- Security requirements referenced: 15 of 15.
- Use cases referenced by at least one requirement: 26 of 26; unreferenced: none.
- Requirements named in some use case: 139 of 141 (the rest are covered through their area documents and acceptance statements).
- Use-case references to unknown requirement IDs: none.
