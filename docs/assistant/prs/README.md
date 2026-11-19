# Intelligent Assistant - Product Requirements Baseline (Prompt 01)

Status: **APPROVED requirements (owner, 2026-11-18; see `../decisions/README.md`), product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

Central requirements index. Extends, does not duplicate, `docs/assistant/baseline/` (Prompt 00). No equivalent approved product-requirements document exists in the repository; the existing related items are the M15 module pack use cases (UC-249, 264, 265, 266, 269, 270, 390) and `docs/engineering/web-ar-assistant.md`, which are referenced rather than copied.

## Documents

| #   | Document                                                          | File                                                                                             |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 01  | Intelligent Assistant Product Vision                              | [01-product-vision.md](01-product-vision.md)                                                     |
| 02  | Product Requirements Specification                                | [02-product-requirements-specification.md](02-product-requirements-specification.md)             |
| 03  | User Persona Catalogue                                            | [03-user-persona-catalogue.md](03-user-persona-catalogue.md)                                     |
| 04  | Functional Requirements Catalogue                                 | [04-functional-requirements-catalogue.md](04-functional-requirements-catalogue.md)               |
| 05  | Non-Functional Requirements Catalogue (and security requirements) | [05-non-functional-requirements-catalogue.md](05-non-functional-requirements-catalogue.md)       |
| 06  | Interaction and UX Requirements                                   | [06-interaction-and-ux-requirements.md](06-interaction-and-ux-requirements.md)                   |
| 07  | Business Intelligence Requirements                                | [07-business-intelligence-requirements.md](07-business-intelligence-requirements.md)             |
| 08  | Business Action Requirements                                      | [08-business-action-requirements.md](08-business-action-requirements.md)                         |
| 09  | Conversational Intelligence Requirements                          | [09-conversational-intelligence-requirements.md](09-conversational-intelligence-requirements.md) |
| 10  | Business Context Requirements                                     | [10-business-context-requirements.md](10-business-context-requirements.md)                       |
| 11  | Memory and Privacy Requirements                                   | [11-memory-and-privacy-requirements.md](11-memory-and-privacy-requirements.md)                   |
| 12  | Proactive Intelligence Requirements                               | [12-proactive-intelligence-requirements.md](12-proactive-intelligence-requirements.md)           |
| 13  | Multilingual Requirements                                         | [13-multilingual-requirements.md](13-multilingual-requirements.md)                               |
| 14  | Use Case Catalogue                                                | [14-use-case-catalogue.md](14-use-case-catalogue.md)                                             |
| 15  | MVP Scope Definition                                              | [15-mvp-scope-definition.md](15-mvp-scope-definition.md)                                         |
| 16  | Release Roadmap                                                   | [16-release-roadmap.md](16-release-roadmap.md)                                                   |
| 17  | Requirements Traceability Matrix                                  | [17-requirements-traceability-matrix.md](17-requirements-traceability-matrix.md)                 |
| 18  | Product Acceptance Criteria                                       | [18-product-acceptance-criteria.md](18-product-acceptance-criteria.md)                           |

## Identifier scheme

| Prefix         | Meaning                                                                                                | Count |
| -------------- | ------------------------------------------------------------------------------------------------------ | ----- |
| PO-nn          | Product objective                                                                                      | 12    |
| PE-nn          | Persona                                                                                                | 11    |
| FR-AAA-nn      | Functional requirement; AAA = CNV, TXT, VOI, VIS, MMD, APP, CTX, MEM, BIZ, ACT, VER, PRO, LNG, UX, GOV | 141   |
| NF-nn          | Non-functional requirement                                                                             | 15    |
| SR-nn          | Security requirement                                                                                   | 15    |
| BI-nn          | Business intelligence capability                                                                       | 11    |
| ACT-R/P/E/X-nn | Catalogued action (read, prepare, execute, excluded)                                                   | 24    |
| AUC-nn         | Use case                                                                                               | 26    |
| PS-nn          | Proactive scenario                                                                                     | 8     |
| PD-nn          | Open product decision                                                                                  | 20    |
| AC-FR-...      | Acceptance criterion of a functional requirement                                                       | 141   |

Requirement files `04`, `05`, `14` and `17` are generated from one data source so their counts agree.

## Status

Approved by the owner on 2026-11-18 (see `../decisions/README.md`); open decisions remain listed. Nothing here selects technology. Next phase (PROMPT 02) starts only on explicit approval.
