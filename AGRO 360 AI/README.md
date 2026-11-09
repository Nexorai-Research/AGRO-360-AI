# AGRO 360 AI — Documentation Set

Medhavya Systems | Last reorganised: 2026-11-01 | Index version 2.0

This folder is the single source of documentation for AGRO 360 AI (multi-tenant agro-retail ERP). The implementation lives in a separate repository (see §6).
A pre-cleanup backup exists outside this folder: `D:\Medhavya Systems\_backup_AGRO360_docs_2026-11-01_before-cleanup.zip`.

## 1. Where things are
| Folder | What it holds | Start with |
|---|---|---|
| `01_Governance/` | Approval record, document inventory, open-decisions register and work queue, roadmap, gap analysis, readiness audit, execution rules, exit criteria, cleanup log | `Approval_Record_V1.0.md` |
| `02_Requirements/` | Doc 01 traceability matrix, Doc 02 gap & conflict analysis, Doc 03 consolidated use-case spec (UC-001–425), refined specs M01–M16, bespoke specs M17–M24, draft gap use cases, supplementary specs S01–S04 | `Doc03_Consolidated_Use_Case_Specification_V1.0.docx` |
| `03_Architecture/` | **Software Architecture Document V3.0**, architecture registers, feature-to-architecture coverage matrix, blueprint, reference phase documents (2.3–2.7, technology spec) | `Software_Architecture_Document_V3.0.docx` |
| `04_Engineering_Specifications/` | Doc04–Doc28 engineering specification set | see §2 |
| `05_Domain_Specifications/` | 79 domain specifications (D2701–D3804) grouped by phase; evidence templates in `90_Evidence_Templates/` | the group for the release you are building |
| `06_Modules/` | One folder per module (M01-M16): overview, owned use cases and features, and **copies** of the specs that govern it. Generated from the Feature Architecture Coverage Matrix; edit the originals, not the copies | `06_Modules/README.md` |
| `99_Archive/` | Superseded versions and duplicate alternatives (kept for reference only) | — |

## 2. The 28-document set
| Doc | Title | Location |
|---|---|---|
| 01 | Feature-to-Use-Case Traceability Matrix V1.1 | `02_Requirements/` |
| 02 | Requirements Gap & Conflict Analysis | `02_Requirements/` |
| 03 | Consolidated Use Case Specification | `02_Requirements/` |
| 04–28 | System architecture, database, API, security, UI/UX, notifications, reporting, AI (3), testing, deployment, observability, backup/DR, performance, maintenance, support, licensing, product analytics, data governance, import/export, multi-tenant, identity, administration, workflow | `04_Engineering_Specifications/` (`DocNN_Title_V1.0.docx`) |

## 3. Domain specification groups (`05_Domain_Specifications/`)
| Folder | Documents | Release |
|---|---|---|
| `10_Transaction_Core` | D2701–D2713 glossary, ERD, procurement, receipt, inventory, POS, payments, finance posting, API/events, state machines, abuse cases, test strategy, runbook | R1–R3 |
| `11_Returns_Credit_Costing` | D2801–D2805 | R4–R5 |
| `12_ERP_Expansion` | D2901–D2907 | R5 |
| `13_Agriculture` | D3001–D3007 | R6 |
| `14_Compliance_Localization_Privacy` | D3101–D3105 | R3–R5 |
| `15_Offline_Edge` | D3201–D3205 | R8 |
| `16_AI` | D3301–D3307 | R7 |
| `17_Integrations_Devices` | D3401–D3405 | R4–R8 |
| `18_UX` | D3501–D3505 | R0–R4 |
| `19_Platform_Operations_Security` | D3601–D3608 | R0–R4 |
| `20_Quality_Release` | D3701–D3708 | R0–R4 |
| `21_Product_Governance` | D3801–D3804 | R0 onward |
| `90_Evidence_Templates` | D2601–D2603, D2714 — need a real repository, commit and named approvers | R0, R3 |

## 4. Status vocabulary (keep these states separate)
DRAFT → IN REVIEW → APPROVED (named owner approved a specific version) → IMPLEMENTED (code exists at a recorded commit) → VERIFIED (required tests passed, evidence kept) → ACCEPTED (formal milestone/release decision). A document can be APPROVED while its capability is not IMPLEMENTED.

## 5. Current status (2026-11-01)
- Owner statement of approval recorded for the architecture baseline, the 79 domain specs, the use-case specs and the scope: `01_Governance/Approval_Record_V1.0.md` (reviewer names/dates are not recorded).
- Open decisions are tracked in `01_Governance/Open_Decisions_Register_and_Work_Queue_V1.0.xlsx`; approving documents did not answer them.
- Evidence records D2601–D2603 and D2714 are still templates.
- File naming: `DocNN_…` for the numbered set, `Dxxxx_…` for domain specs, versions in the file name (`_V1.0`). Superseded files go to `99_Archive/`, not to a second copy next to the original.

## 6. Implementation repository
Local: `D:\Medhavya Systems\agro360-ai` | GitHub: https://github.com/Nexorai-Research/AGRO-360-AI (R0 walking skeleton; its README still points to the old `Master/` path for the architecture document — now `03_Architecture/`).
