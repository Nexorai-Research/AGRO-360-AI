# 16 Contract Versioning and Compatibility Policy

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

Builds on `modules/15` (decision MD-02 still open for the approving body) and on existing conventions.

| Topic                    | Policy                                                                                                                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API versioning           | Path version `api/v1` (existing, ADR-C1) is the major API line. Within it only compatible changes. A breaking change needs a new path version or a new operation, plus approval by the contract owner and every consumer owner           |
| Contract version         | Each contract carries `major.minor`. Additive optional field, new optional operation or new documented error code is minor                                                                                                               |
| Event versioning         | The `schema_version` integer in the envelope [V] is the event's major version. Additive payload fields keep the version; any removal, rename or meaning change increments it and the producer emits both versions for one release window |
| Schema evolution         | Database changes for new assistant state are forward-only numbered migrations (existing convention); widening a closed value list is done by re-creating the CHECK constraint as in `0056` and `0060`                                    |
| Backward compatibility   | Existing business endpoints and events are never changed by assistant work; the existing `/assistant/chat*` request and response are pinned by characterization tests                                                                    |
| Forward compatibility    | Consumers ignore unknown fields and unknown event types; unknown error codes are treated as a generic failure                                                                                                                            |
| Deprecation              | A contract is marked deprecated in the catalogue, remains for at least one full release, emits telemetry on use, and is removed after consumers confirm                                                                                  |
| Consumer compatibility   | Contract tests of every known consumer run against each proposed change before approval                                                                                                                                                  |
| Contract migration       | Dual-write or dual-read for one window; the end date is in the change record                                                                                                                                                             |
| Breaking-change approval | Contract owner, all consumer owners, Security Lead if a security requirement is touched, and the owner when business behaviour changes                                                                                                   |
| Existing consumers       | Existing consumers of business modules must not be broken: the assistant is a consumer only and changes no producer                                                                                                                      |

## Version record (ACR-003 to ACR-009)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

Contract versions stay 1.0 for every contract (the changes are additive or corrective documentation). The baseline moves from 1.0.0 to **1.1.0** (non-breaking contract change class, minor increment per `governance/12`).
