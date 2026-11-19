# 10 Engineering Change Control Policy

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

## 1. Principle

The frozen baseline changes only through a change request. Nobody edits a frozen file without one. A change that is ambiguous in its intended decision is not a documentation fix: it is an approval item.

## 2. Change request content (all 14 items required)

| #   | Item                                                    |
| --- | ------------------------------------------------------- |
| 1   | Change request ID (`ACR-nnn`, sequential, never reused) |
| 2   | Requesting owner                                        |
| 3   | Business justification                                  |
| 4   | Affected requirements (IDs)                             |
| 5   | Affected modules (IDs)                                  |
| 6   | Affected APIs and contracts (IDs)                       |
| 7   | Security impact (SEC, TH, ST IDs)                       |
| 8   | Data impact (ADC IDs, retention, isolation)             |
| 9   | Backward compatibility impact                           |
| 10  | Testing impact                                          |
| 11  | Risk assessment (severity and likelihood)               |
| 12  | Approval authority (from section 3)                     |
| 13  | Rollback or recovery strategy where applicable          |
| 14  | Verification criteria                                   |

## 3. Classes and approval

| Class                        | Examples                                                                                                                                                 | Approval authority                                                                | Required evidence                                                       | Verification                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------ |
| MINOR DOCUMENTATION CHANGE   | Wording, formatting, path precision, notes; no meaning change                                                                                            | Document owner                                                                    | Change record only; one reviewer                                        | Diff review                                |
| NON-BREAKING CONTRACT CHANGE | Additive optional field, new optional operation, documented new error code mapped to existing status, clarification that does not alter behaviour        | Contract owner and every consumer owner                                           | Contract tests of both sides; version minor                             | Consumer tests pass                        |
| MODULE INTERNAL CHANGE       | Change inside one module with no contract, data ownership or security effect                                                                             | Module owner                                                                      | Module tests and regression; change record                              | Module acceptance still holds              |
| CROSS-MODULE CHANGE          | Change touching two or more modules, ownership of a responsibility, or a dependency edge                                                                 | Architecture owner and all affected module owners                                 | Dependency test, integration suites, updated matrices                   | No cycle; contracts tests pass             |
| SECURITY-CRITICAL CHANGE     | Anything touching authentication, authorization, tenant isolation, approval, audit, data classification, external processing, or the never-executed list | Owner with Security Lead review and Data Protection Owner where data is concerned | Security tests (`security/14`), threat model update, fail-closed checks | Zero open Critical or High defect          |
| ARCHITECTURAL CHANGE         | New component or module, new deployable, new store, change of an ADR, change of scope, selection of a technology or provider                             | Owner on the Architecture owner's recommendation                                  | New or amended ADR, impact on all baselines, entry criteria re-check    | ADR approved; baseline version incremented |
| BREAKING CHANGE              | Removal or meaning change of a contract field, operation or event; change to existing business endpoints or events (not permitted for assistant work)    | Owner, contract owner, all consumer owners                                        | Dual-version window, migration plan, compatibility tests                | No existing consumer broken                |

## 4. Process

1. Raise the request with all 14 items; the Architecture owner classifies it (the stricter class wins when unclear).
2. Impact check against `14` (traceability) and the dependency test.
3. Approval per class; the approver cannot be the requester for SECURITY-CRITICAL, ARCHITECTURAL or BREAKING changes.
4. Apply the change; record before and after hashes.
5. Verify against the stated criteria; update the baseline register and version (`12`).
6. Close the request; open follow-up requests for deferred parts.

## 5. Emergency changes

A security incident may require immediate containment using existing switches (`security/15`); that is operation, not baseline change. Any resulting baseline change is raised within one working day and approved retroactively.

## 6. Prohibited

Silent overwrite of an approved document; changing an existing business module's contract or rules as part of assistant work; adding a dependency edge without the dependency test; starting implementation outside an approved work package; regenerating a frozen document.

## 7. Change record log

| ID              | Date       | Class                        | Change                                                                                                                            | Finding             | Approval                                          | Verification                                                                               |
| --------------- | ---------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| ACR-001         | 2026-11-18 | MINOR DOCUMENTATION CHANGE   | Appended 'Validation correction (VF-13)' to `arch/16` (CMP-10 supports FR-GOV-01, FR-GOV-06, FR-CNV-08; CMP-28 conditional)       | VF-13               | Prompt 07 s6 (unambiguous, additive)              | section present; no row changed                                                            |
| ACR-002         | 2026-11-18 | MINOR DOCUMENTATION CHANGE   | Terminology note in `arch/06`, `prs/08`, `security/06`                                                                            | VF-16               | Prompt 07 s6 (unambiguous, additive)              | note present in three files                                                                |
| ACR-000 (retro) | 2026-11-18 | MINOR DOCUMENTATION CHANGE   | Prompt 06 corrections VF-14, VF-15, VF-19                                                                                         | VF-14, VF-15, VF-19 | Prompt 06 s18                                     | see `03`                                                                                   |
| ACR-003         | 2026-11-19 | NON-BREAKING CONTRACT CHANGE | Error code mapping appended to `contracts/05`, `17`                                                                               | VF-06               | Owner: "all recommended approved hai, apply karo" | before and after hashes in `closure/WP_T9_CHANGE_REQUEST_PACK.md`; baseline 1.1.0 manifest |
| ACR-004         | 2026-11-19 | CROSS-MODULE CHANGE          | Event consumption is not a dependency; one audit path; EV-A09 self-consumption removed (`contracts/08`, `09`, `modules/08`, `09`) | VF-05               | Owner: "all recommended approved hai, apply karo" | before and after hashes in `closure/WP_T9_CHANGE_REQUEST_PACK.md`; baseline 1.1.0 manifest |
| ACR-005         | 2026-11-19 | CROSS-MODULE CHANGE          | One owner per contract (11 API, 5 data) in `contracts/05`, `03`, `02`                                                             | VF-07               | Owner: "all recommended approved hai, apply karo" | before and after hashes in `closure/WP_T9_CHANGE_REQUEST_PACK.md`; baseline 1.1.0 manifest |
| ACR-006         | 2026-11-19 | NON-BREAKING CONTRACT CHANGE | Consolidated failure matrix adopted in `contracts/17`; notes in `arch/13`, `security/15`                                          | VF-09               | Owner: "all recommended approved hai, apply karo" | before and after hashes in `closure/WP_T9_CHANGE_REQUEST_PACK.md`; baseline 1.1.0 manifest |
| ACR-007         | 2026-11-19 | NON-BREAKING CONTRACT CHANGE | Authority class and branch scope for 14 data contracts (`contracts/03`, `01`)                                                     | VF-23               | Owner: "all recommended approved hai, apply karo" | before and after hashes in `closure/WP_T9_CHANGE_REQUEST_PACK.md`; baseline 1.1.0 manifest |
| ACR-008         | 2026-11-19 | NON-BREAKING CONTRACT CHANGE | `causationId` as additive payload field confirmed (`contracts/08`, `20`)                                                          | KC-03               | Owner: "all recommended approved hai, apply karo" | before and after hashes in `closure/WP_T9_CHANGE_REQUEST_PACK.md`; baseline 1.1.0 manifest |
| ACR-009         | 2026-11-19 | NON-BREAKING CONTRACT CHANGE | Verified no event name collision with M02 (`contracts/08`, `20`)                                                                  | KC-08               | Owner: "all recommended approved hai, apply karo" | before and after hashes in `closure/WP_T9_CHANGE_REQUEST_PACK.md`; baseline 1.1.0 manifest |
