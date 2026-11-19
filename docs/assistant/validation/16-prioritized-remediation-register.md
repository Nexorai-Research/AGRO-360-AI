# 16 Prioritized Remediation Register

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

## 1. Findings (Prompt 06 section 17 fields)

Priority P1 (before dependent implementation), P2 (before contracts are used), P3 (before release), P4 (documentation pass), P5 (none).

### VF-01 The enforcement point for server-side approval of chat writes is undefined under owner decision option A

| Item                      | Content                                                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 Finding ID              | VF-01                                                                                                                                                                                                                                                                                |
| 2 Category                | Security / Architecture                                                                                                                                                                                                                                                              |
| 3 Severity                | HIGH                                                                                                                                                                                                                                                                                 |
| 4 Description             | The enforcement point for server-side approval of chat writes is undefined under owner decision option A. The browser calls owner endpoints with the person's token, and those endpoints check permission and idempotency only                                                       |
| 5 Evidence                | `apps/api/src/sales.controller.ts` write wrapper and `crm-admin.controller.ts` `postCustomer` contain no approval check; the approval token exists only in `modules/ai/src/domain/approval.ts` and `ai-actions.controller.ts`; decision record item 1; contracts KC-01               |
| 6 Affected documents      | decisions/README.md, arch/14 (ADR-AR-07), security/06, 07, contracts/05 (API-D4), 20                                                                                                                                                                                                 |
| 7 Affected modules        | MOD-009, MOD-010                                                                                                                                                                                                                                                                     |
| 8 Business impact         | A modified client could execute a chat write without the approval the owner requires                                                                                                                                                                                                 |
| 9 Technical impact        | No component verifies the approval before the owner endpoint is called                                                                                                                                                                                                               |
| 10 Recommended correction | Owner chooses: an assistant execute step in the API layer that verifies the approval and invokes the owning module's public port in-process under the person's request context (no new credential, no owner endpoint change); or accept browser-only confirmation for the two writes |
| 11 Required approval      | Owner (security and architecture decision)                                                                                                                                                                                                                                           |
| 12 Verification criteria  | A written decision names the enforcement point; tamper, replay and bypass tests (ST-15, ST-16) can be written against it                                                                                                                                                             |
| Remediation action class  | SECURITY DECISION REQUIRED; ARCHITECTURE DECISION REQUIRED                                                                                                                                                                                                                           |
| Priority and owner        | P1; Security Lead, Architecture owner                                                                                                                                                                                                                                                |
| Status                    | OPEN                                                                                                                                                                                                                                                                                 |

### VF-02 `ai

| Item                      | Content                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-02                                                                                                                                       |
| 2 Category                | Data                                                                                                                                        |
| 3 Severity                | HIGH                                                                                                                                        |
| 4 Description             | `ai.approval` requires a recommendation id, so chat proposals have no approval record to use                                                |
| 5 Evidence                | `database/migrations/0055_m15_ai_foundation.sql` (`ai.approval.recommendation_id NOT NULL`, composite foreign key); contracts KC-02, ADC-10 |
| 6 Affected documents      | contracts/03, 05, 20; security/07                                                                                                           |
| 7 Affected modules        | MOD-010                                                                                                                                     |
| 8 Business impact         | Chat write approvals cannot be recorded in the existing approval store                                                                      |
| 9 Technical impact        | A later migration is needed (not in this phase)                                                                                             |
| 10 Recommended correction | Decide the proposal and approval record for non-recommendation actions; separate approved migration later                                   |
| 11 Required approval      | Owner approval of the data design; migration approval later                                                                                 |
| 12 Verification criteria  | Approval of a chat proposal can be stored and verified in a disposable-database test                                                        |
| Remediation action class  | ARCHITECTURE DECISION REQUIRED; IMPLEMENTATION DEPENDENCY                                                                                   |
| Priority and owner        | P1; M15 owner                                                                                                                               |
| Status                    | OPEN                                                                                                                                        |

### VF-03 No approver, terms or residency decision exists for the external reasoning service; speech and vision processor terms are also unknown

| Item                      | Content                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-03                                                                                                                                  |
| 2 Category                | Security                                                                                                                               |
| 3 Severity                | HIGH                                                                                                                                   |
| 4 Description             | No approver, terms or residency decision exists for the external reasoning service; speech and vision processor terms are also unknown |
| 5 Evidence                | contracts KC-14, security SI-01, SI-02, `apps/api/src/config.ts`                                                                       |
| 6 Affected documents      | security/08, contracts/05 (API-C2)                                                                                                     |
| 7 Affected modules        | MOD-007, MOD-003, MOD-013                                                                                                              |
| 8 Business impact         | No feature that sends business data outside the platform can be released                                                               |
| 9 Technical impact        | Response contract is capability-level only                                                                                             |
| 10 Recommended correction | Record approver, terms, retention and residency before any release that sends data out                                                 |
| 11 Required approval      | Business owner                                                                                                                         |
| 12 Verification criteria  | Processor register filled for each boundary (SEC-DAT-08)                                                                               |
| Remediation action class  | BUSINESS OWNER APPROVAL REQUIRED                                                                                                       |
| Priority and owner        | P1; Owner, Data Protection Owner                                                                                                       |
| Status                    | OPEN                                                                                                                                   |

### VF-04 Owner decision says `add_customer` needs confirmation, but FR-ACT-05, SEC-ACT-04 and the capability matrix require server-side approval for every Class C action, and `add_customer` is classed C

| Item                      | Content                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-04                                                                                                                                                                                             |
| 2 Category                | Requirements contradiction                                                                                                                                                                        |
| 3 Severity                | MEDIUM                                                                                                                                                                                            |
| 4 Description             | Owner decision says `add_customer` needs confirmation, but FR-ACT-05, SEC-ACT-04 and the capability matrix require server-side approval for every Class C action, and `add_customer` is classed C |
| 5 Evidence                | decisions/README.md item 4; `prs/04` FR-ACT-05; `security/06` class table; `security/03` capability row 'Add customer'; `modules/06` tool classification                                          |
| 6 Affected documents      | prs/04, security/03, 06, arch/06, modules/02                                                                                                                                                      |
| 7 Affected modules        | MOD-010, MOD-008                                                                                                                                                                                  |
| 8 Business impact         | Either a lower control than documented is intended, or the decision text is incomplete                                                                                                            |
| 9 Technical impact        | Two incompatible control levels for one tool                                                                                                                                                      |
| 10 Recommended correction | Owner confirms: add_customer stays Class C with approval, or is reclassified (for example Class B-like confirmation) and the documents are updated                                                |
| 11 Required approval      | Owner                                                                                                                                                                                             |
| 12 Verification criteria  | One tool class and control level appears in every document                                                                                                                                        |
| Remediation action class  | SECURITY DECISION REQUIRED                                                                                                                                                                        |
| Priority and owner        | P2; Security Lead                                                                                                                                                                                 |
| Status                    | OPEN                                                                                                                                                                                              |

### VF-05 Assistant events create dependencies that the module graph does not show and that contradict the rule 'sink modules depend on nothing': 9 producer-consumer pairs have no module contract; audit and outcome data travel both by call (INT-22, INT-23, INT-29) and by event (EV-A03, A06, A07, A09); EV-A09 has its own producer as consumer; treating consumers as dependents produces logical cycles through MOD-016, MOD-015 and MOD-017

| Item                      | Content                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-05                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2 Category                | Architecture consistency                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 3 Severity                | MEDIUM                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4 Description             | Assistant events create dependencies that the module graph does not show and that contradict the rule 'sink modules depend on nothing': 9 producer-consumer pairs have no module contract; audit and outcome data travel both by call (INT-22, INT-23, INT-29) and by event (EV-A03, A06, A07, A09); EV-A09 has its own producer as consumer; treating consumers as dependents produces logical cycles through MOD-016, MOD-015 and MOD-017 |
| 5 Evidence                | `contracts/08` events EV-A01 to EV-A09 against `modules/06` and `modules/09` rule 1; computed in this report (`06`)                                                                                                                                                                                                                                                                                                                         |
| 6 Affected documents      | contracts/08, 09, modules/09, 08                                                                                                                                                                                                                                                                                                                                                                                                            |
| 7 Affected modules        | MOD-006, 009, 010, 012, 014, 015, 016, 017                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8 Business impact         | Duplicate audit paths can diverge; hidden coupling                                                                                                                                                                                                                                                                                                                                                                                          |
| 9 Technical impact        | Two sources of truth for the same record; unclear dependency semantics                                                                                                                                                                                                                                                                                                                                                                      |
| 10 Recommended correction | Decide that event consumption is not a module dependency (notification only) and that audit and outcome travel by one path, then correct the matrices                                                                                                                                                                                                                                                                                       |
| 11 Required approval      | Architecture owner                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 12 Verification criteria  | Single path per record documented; dependency test includes events                                                                                                                                                                                                                                                                                                                                                                          |
| Remediation action class  | ARCHITECTURE DECISION REQUIRED                                                                                                                                                                                                                                                                                                                                                                                                              |
| Priority and owner        | P2; Architecture owner                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Status                    | OPEN                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### VF-06 15 error codes in the API catalogue do not exist in the platform's error map while equivalents do (for example APPROVAL_INVALID versus AI_APPROVAL_INVALID, MODEL_UNAVAILABLE versus ASSISTANT_UNAVAILABLE, EXPIRED versus RECOMMENDATION_EXPIRED); both VALIDATION and VALIDATION_FAILED appear (CR-023)

| Item                      | Content                                                                                                                                                                                                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-06                                                                                                                                                                                                                                                                                                     |
| 2 Category                | API contracts                                                                                                                                                                                                                                                                                             |
| 3 Severity                | MEDIUM                                                                                                                                                                                                                                                                                                    |
| 4 Description             | 15 error codes in the API catalogue do not exist in the platform's error map while equivalents do (for example APPROVAL_INVALID versus AI_APPROVAL_INVALID, MODEL_UNAVAILABLE versus ASSISTANT_UNAVAILABLE, EXPIRED versus RECOMMENDATION_EXPIRED); both VALIDATION and VALIDATION_FAILED appear (CR-023) |
| 5 Evidence                | `apps/api/src/http.ts` STATUS map (292 codes) versus `contracts/05`; new codes: AMBIGUOUS, APPROVAL_INVALID, EXPIRED, MALFORMED, MODEL_UNAVAILABLE, NONE_FOUND, PARTIAL, PROHIBITED, REJECTED, RESTRICTED_CONTENT, TAMPERED, TIMEOUT, TOO_LATE, UNAVAILABLE, VERIFY_FAILED                                |
| 6 Affected documents      | contracts/05, 17                                                                                                                                                                                                                                                                                          |
| 7 Affected modules        | MOD-006, 009, 010                                                                                                                                                                                                                                                                                         |
| 8 Business impact         | Clients and tests would meet two vocabularies                                                                                                                                                                                                                                                             |
| 9 Technical impact        | Inconsistent error handling                                                                                                                                                                                                                                                                               |
| 10 Recommended correction | Map each proposed code to an existing code where one exists; introduce a new code only with a status mapping                                                                                                                                                                                              |
| 11 Required approval      | Contract owner                                                                                                                                                                                                                                                                                            |
| 12 Verification criteria  | Every code in the catalogue is in the platform map or has an approved mapping                                                                                                                                                                                                                             |
| Remediation action class  | CONTRACT CORRECTION                                                                                                                                                                                                                                                                                       |
| Priority and owner        | P2; Assistant Platform Lead                                                                                                                                                                                                                                                                               |
| Status                    | OPEN                                                                                                                                                                                                                                                                                                      |

### VF-07 5 of 14 data contracts and 11 of 29 API contracts name more than one owner, against the one-owner rule

| Item                      | Content                                                                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-07                                                                                                                         |
| 2 Category                | Ownership                                                                                                                     |
| 3 Severity                | MEDIUM                                                                                                                        |
| 4 Description             | 5 of 14 data contracts and 11 of 29 API contracts name more than one owner, against the one-owner rule                        |
| 5 Evidence                | `modules/04` rule 1 and `modules/03` against `contracts/03` and `contracts/05` (data: ADC-01, ADC-03, ADC-04, ADC-09, ADC-13) |
| 6 Affected documents      | contracts/02, 03, 05                                                                                                          |
| 7 Affected modules        | MOD-001, 006, 009, 012, 016                                                                                                   |
| 8 Business impact         | Unclear accountability for changes                                                                                            |
| 9 Technical impact        | Ambiguous contract change approval                                                                                            |
| 10 Recommended correction | Name one owning module per contract and list the others as consumers or hosts                                                 |
| 11 Required approval      | Architecture owner                                                                                                            |
| 12 Verification criteria  | Every contract has exactly one owner module                                                                                   |
| Remediation action class  | CONTRACT CORRECTION                                                                                                           |
| Priority and owner        | P2; Architecture owner                                                                                                        |
| Status                    | OPEN                                                                                                                          |

### VF-09 Failure documents lack classification, retry eligibility, audit requirement, data consistency and final status for each scenario, and treat approval expiration only inside 'invalid approval reference'

| Item                      | Content                                                                                                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-09                                                                                                                                                                                                    |
| 2 Category                | Failure handling                                                                                                                                                                                         |
| 3 Severity                | MEDIUM                                                                                                                                                                                                   |
| 4 Description             | Failure documents lack classification, retry eligibility, audit requirement, data consistency and final status for each scenario, and treat approval expiration only inside 'invalid approval reference' |
| 5 Evidence                | `arch/13` and `contracts/17` columns; Prompt 06 section 14 attribute list                                                                                                                                |
| 6 Affected documents      | arch/13, contracts/17, security/15                                                                                                                                                                       |
| 7 Affected modules        | MOD-006, 009, 010                                                                                                                                                                                        |
| 8 Business impact         | Recovery behaviour could be implemented inconsistently                                                                                                                                                   |
| 9 Technical impact        | Missing attributes                                                                                                                                                                                       |
| 10 Recommended correction | Adopt the consolidated matrix in `12` (proposed correction)                                                                                                                                              |
| 11 Required approval      | Architecture owner                                                                                                                                                                                       |
| 12 Verification criteria  | Every failure has the eight attributes in the approved catalogue                                                                                                                                         |
| Remediation action class  | CONTRACT CORRECTION                                                                                                                                                                                      |
| Priority and owner        | P2; Assistant Platform Lead                                                                                                                                                                              |
| Status                    | OPEN                                                                                                                                                                                                     |

### VF-10 Requiring `ai

| Item                      | Content                                                                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-10                                                                                                                                                           |
| 2 Category                | Implementation dependency                                                                                                                                       |
| 3 Severity                | MEDIUM                                                                                                                                                          |
| 4 Description             | Requiring `ai.assistant.use` for chat while Cashier, HR Manager, Field Officer and Auditor do not hold it would lock them out until the identity seed grants it |
| 5 Evidence                | `modules/identity/src/domain/identity.ts` SYSTEM_ROLES (permission lists); `assistant.controller.ts` gate `identity.session.view`; security/03 s3               |
| 6 Affected documents      | security/03, contracts/05 (API-A2)                                                                                                                              |
| 7 Affected modules        | MOD-006, MOD-016                                                                                                                                                |
| 8 Business impact         | Users lose the assistant at rollout                                                                                                                             |
| 9 Technical impact        | Ordering of seed change and permission tightening                                                                                                               |
| 10 Recommended correction | Sequence: grant first, then require; owner of M02 approves the seed change                                                                                      |
| 11 Required approval      | M02 owner                                                                                                                                                       |
| 12 Verification criteria  | Test: each role can chat after the change                                                                                                                       |
| Remediation action class  | IMPLEMENTATION DEPENDENCY                                                                                                                                       |
| Priority and owner        | P2; M02 module owner                                                                                                                                            |
| Status                    | OPEN                                                                                                                                                            |

### VF-11 Idempotency-key coverage of state-changing routes is shown only by counting wrapper calls (779 routes counted); several controllers show fewer calls than routes

| Item                      | Content                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-11                                                                                                                                                               |
| 2 Category                | Idempotency                                                                                                                                                         |
| 3 Severity                | MEDIUM                                                                                                                                                              |
| 4 Description             | Idempotency-key coverage of state-changing routes is shown only by counting wrapper calls (779 routes counted); several controllers show fewer calls than routes    |
| 5 Evidence                | Counts computed from `apps/api/src/*.controller.ts` (for example catalogue 48 of 56, platform 2 of 19, sync 3 of 8, security 13 of 16, ai 7 of 12); contracts KC-12 |
| 6 Affected documents      | contracts/12                                                                                                                                                        |
| 7 Affected modules        | MOD-009                                                                                                                                                             |
| 8 Business impact         | A used route could allow a duplicate effect                                                                                                                         |
| 9 Technical impact        | Unproven per route                                                                                                                                                  |
| 10 Recommended correction | Route-level coverage test before any route is used by a write tool                                                                                                  |
| 11 Required approval      | Assistant Platform Lead                                                                                                                                             |
| 12 Verification criteria  | Test lists each used route and asserts the key requirement                                                                                                          |
| Remediation action class  | IMPLEMENTATION DEPENDENCY                                                                                                                                           |
| Priority and owner        | P2; Assistant Platform Lead                                                                                                                                         |
| Status                    | OPEN                                                                                                                                                                |

### VF-08 No test definition with criteria for performance and accessibility exists in the testing documents; data contracts and events have no per-contract acceptance criteria

| Item                      | Content                                                                                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-08                                                                                                                                                                             |
| 2 Category                | Testing                                                                                                                                                                           |
| 3 Severity                | MEDIUM                                                                                                                                                                            |
| 4 Description             | No test definition with criteria for performance and accessibility exists in the testing documents; data contracts and events have no per-contract acceptance criteria            |
| 5 Evidence                | `security/14`, `contracts/18`, `modules/12` contain no performance or accessibility test kind; `contracts/03` and `contracts/08` have no acceptance item; targets depend on PD-12 |
| 6 Affected documents      | contracts/03, 08, 18, security/14, modules/12, prs/05                                                                                                                             |
| 7 Affected modules        | MOD-001, 003, 017, 018                                                                                                                                                            |
| 8 Business impact         | Quality of voice and accessibility cannot be accepted objectively                                                                                                                 |
| 9 Technical impact        | Missing verification                                                                                                                                                              |
| 10 Recommended correction | Add performance (measure then set) and accessibility test kinds; add acceptance criteria rows to data and event contracts                                                         |
| 11 Required approval      | Quality Lead and owner (targets PD-12)                                                                                                                                            |
| 12 Verification criteria  | Every contract has a verification criterion; performance and accessibility tests defined                                                                                          |
| Remediation action class  | CONTRACT CORRECTION; BUSINESS OWNER APPROVAL REQUIRED (targets)                                                                                                                   |
| Priority and owner        | P3; Quality Lead                                                                                                                                                                  |
| Status                    | OPEN                                                                                                                                                                              |

### VF-12 FR-GOV-06 (R1, limits shared across instances) and SEC-API-03 depend on ADR-AR-13, which is unresolved

| Item                      | Content                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1 Finding ID              | VF-12                                                                                                  |
| 2 Category                | Release dependency                                                                                     |
| 3 Severity                | MEDIUM                                                                                                 |
| 4 Description             | FR-GOV-06 (R1, limits shared across instances) and SEC-API-03 depend on ADR-AR-13, which is unresolved |
| 5 Evidence                | `prs/04` FR-GOV-06; `security/01` SEC-API-03; `arch/14` ADR-AR-13; security SI-05                      |
| 6 Affected documents      | prs/04, security/01, arch/14                                                                           |
| 7 Affected modules        | MOD-016                                                                                                |
| 8 Business impact         | Cost control weaker with more than one instance                                                        |
| 9 Technical impact        | Requirement cannot be implemented without topology                                                     |
| 10 Recommended correction | Record deployment topology decision                                                                    |
| 11 Required approval      | Owner                                                                                                  |
| 12 Verification criteria  | Topology decision recorded                                                                             |
| Remediation action class  | ARCHITECTURE DECISION REQUIRED                                                                         |
| Priority and owner        | P3; Platform Operations Owner                                                                          |
| Status                    | OPEN                                                                                                   |

### VF-13 Component(s) without a mapped functional requirement: CMP-10, CMP-28 (gateway CMP-10 has no FR in the matrix; CMP-28 is conditional)

| Item                      | Content                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1 Finding ID              | VF-13                                                                                                                                |
| 2 Category                | Traceability                                                                                                                         |
| 3 Severity                | LOW                                                                                                                                  |
| 4 Description             | Component(s) without a mapped functional requirement: CMP-10, CMP-28 (gateway CMP-10 has no FR in the matrix; CMP-28 is conditional) |
| 5 Evidence                | `arch/16` matrix compared with `arch/03`                                                                                             |
| 6 Affected documents      | arch/16, arch/03                                                                                                                     |
| 7 Affected modules        | MOD-006                                                                                                                              |
| 8 Business impact         | Component justification not visible in the matrix                                                                                    |
| 9 Technical impact        | Traceability gap                                                                                                                     |
| 10 Recommended correction | Map CMP-10 to the gateway-related requirements (FR-GOV-01, FR-CNV-08); hold CMP-28 as conditional                                    |
| 11 Required approval      | Architecture owner                                                                                                                   |
| 12 Verification criteria  | Every component has at least one requirement or an explicit conditional note                                                         |
| Remediation action class  | DOCUMENTATION CORRECTION                                                                                                             |
| Priority and owner        | P3; Architecture owner                                                                                                               |
| Status                    | OPEN                                                                                                                                 |

### VF-23 Data contracts do not carry a field for authority class (authoritative, derived, temporary, memory, cache) or for branch scope, although `contracts/01` defines the classes and the requirements demand branch restrictions and distinguishable derived data

| Item                      | Content                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 Finding ID              | VF-23                                                                                                                                                                                                                                                        |
| 2 Category                | Data                                                                                                                                                                                                                                                         |
| 3 Severity                | LOW                                                                                                                                                                                                                                                          |
| 4 Description             | Data contracts do not carry a field for authority class (authoritative, derived, temporary, memory, cache) or for branch scope, although `contracts/01` defines the classes and the requirements demand branch restrictions and distinguishable derived data |
| 5 Evidence                | `contracts/01` section 3 versus the item list in `contracts/03`                                                                                                                                                                                              |
| 6 Affected documents      | contracts/01, 03                                                                                                                                                                                                                                             |
| 7 Affected modules        | MOD-004, MOD-012, MOD-014                                                                                                                                                                                                                                    |
| 8 Business impact         | Derived data could be mistaken for original records                                                                                                                                                                                                          |
| 9 Technical impact        | Missing field in the contract template                                                                                                                                                                                                                       |
| 10 Recommended correction | Add 'authority class' and 'branch scope' rows to every data contract                                                                                                                                                                                         |
| 11 Required approval      | Architecture owner                                                                                                                                                                                                                                           |
| 12 Verification criteria  | Every contract states both                                                                                                                                                                                                                                   |
| Remediation action class  | CONTRACT CORRECTION                                                                                                                                                                                                                                          |
| Priority and owner        | P3; Architecture owner                                                                                                                                                                                                                                       |
| Status                    | OPEN                                                                                                                                                                                                                                                         |

### VF-14 Identifier prefix `DC-` was used for two different things (defensive controls in security/05 and ownership conflicts in contracts/15)

| Item                      | Content                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-14                                                                                                                                 |
| 2 Category                | Documentation                                                                                                                         |
| 3 Severity                | LOW                                                                                                                                   |
| 4 Description             | Identifier prefix `DC-` was used for two different things (defensive controls in security/05 and ownership conflicts in contracts/15) |
| 5 Evidence                | `security/05` and `contracts/15` rows `DC-01`                                                                                         |
| 6 Affected documents      | contracts/15                                                                                                                          |
| 7 Affected modules        | none                                                                                                                                  |
| 8 Business impact         | Ambiguous references                                                                                                                  |
| 9 Technical impact        | ID collision                                                                                                                          |
| 10 Recommended correction | Renamed the conflict IDs to `OC-nn` in contracts/15                                                                                   |
| 11 Required approval      | none (unambiguous)                                                                                                                    |
| 12 Verification criteria  | No duplicate ID prefix                                                                                                                |
| Remediation action class  | DOCUMENTATION CORRECTION                                                                                                              |
| Priority and owner        | P4; Architecture owner                                                                                                                |
| Status                    | CORRECTED 2026-11-18                                                                                                                  |

### VF-15 MVP scope and roadmap documents still listed PD-05, PD-06, PD-08, PD-09, PD-11 as open blockers after the owner decided them

| Item                      | Content                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-15                                                                                                                        |
| 2 Category                | Documentation                                                                                                                |
| 3 Severity                | LOW                                                                                                                          |
| 4 Description             | MVP scope and roadmap documents still listed PD-05, PD-06, PD-08, PD-09, PD-11 as open blockers after the owner decided them |
| 5 Evidence                | `prs/15` section 'MVP gating decisions', `prs/16` dependency table; `decisions/README.md`                                    |
| 6 Affected documents      | prs/15, prs/16                                                                                                               |
| 7 Affected modules        | none                                                                                                                         |
| 8 Business impact         | Stale scope statement                                                                                                        |
| 9 Technical impact        | Documentation drift                                                                                                          |
| 10 Recommended correction | Added the decision status to both documents                                                                                  |
| 11 Required approval      | none (unambiguous)                                                                                                           |
| 12 Verification criteria  | Documents agree with the decision record                                                                                     |
| Remediation action class  | DOCUMENTATION CORRECTION                                                                                                     |
| Priority and owner        | P4; Product owner                                                                                                            |
| Status                    | CORRECTED 2026-11-18                                                                                                         |

### VF-16 Action categories are named differently: Category A to D (`arch/06`), Read, Prepare, Execute (`prs/08`), Class A to D (`security/06`)

| Item                      | Content                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-16                                                                                                                                 |
| 2 Category                | Documentation                                                                                                                         |
| 3 Severity                | LOW                                                                                                                                   |
| 4 Description             | Action categories are named differently: Category A to D (`arch/06`), Read, Prepare, Execute (`prs/08`), Class A to D (`security/06`) |
| 5 Evidence                | Documents named                                                                                                                       |
| 6 Affected documents      | arch/06, prs/08, security/06                                                                                                          |
| 7 Affected modules        | none                                                                                                                                  |
| 8 Business impact         | Reader confusion                                                                                                                      |
| 9 Technical impact        | Terminology drift                                                                                                                     |
| 10 Recommended correction | Add one mapping note: Read = A, Prepare = B, Execute = C, Restricted = D                                                              |
| 11 Required approval      | Architecture owner                                                                                                                    |
| 12 Verification criteria  | One mapping appears in each of the three documents                                                                                    |
| Remediation action class  | DOCUMENTATION CORRECTION                                                                                                              |
| Priority and owner        | P4; Architecture owner                                                                                                                |
| Status                    | OPEN                                                                                                                                  |

### VF-17 Some documents cite shortened file paths and shorthand route fragments, for example `credit/statement-pdf

| Item                      | Content                                                                                                                                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-17                                                                                                                                                                                                             |
| 2 Category                | Documentation                                                                                                                                                                                                     |
| 3 Severity                | LOW                                                                                                                                                                                                               |
| 4 Description             | Some documents cite shortened file paths and shorthand route fragments, for example `credit/statement-pdf.ts`, `identity/application/approvals.ts`, `domain/approval.ts`, and '/goods-receipts/:id' inside a list |
| 5 Evidence                | Path check against `git ls-files`: full paths exist under `modules/*/src/`                                                                                                                                        |
| 6 Affected documents      | baseline/01, 02, arch/03, contracts/06, 14                                                                                                                                                                        |
| 7 Affected modules        | none                                                                                                                                                                                                              |
| 8 Business impact         | Slower verification                                                                                                                                                                                               |
| 9 Technical impact        | Reference precision                                                                                                                                                                                               |
| 10 Recommended correction | Use full repository paths                                                                                                                                                                                         |
| 11 Required approval      | none                                                                                                                                                                                                              |
| 12 Verification criteria  | All cited paths resolve                                                                                                                                                                                           |
| Remediation action class  | DOCUMENTATION CORRECTION                                                                                                                                                                                          |
| Priority and owner        | P4; Architecture owner                                                                                                                                                                                            |
| Status                    | OPEN                                                                                                                                                                                                              |

### VF-18 Documents carry no version or owner metadata; user stories have no identifiers

| Item                      | Content                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-18                                                                                                         |
| 2 Category                | Documentation                                                                                                 |
| 3 Severity                | LOW                                                                                                           |
| 4 Description             | Documents carry no version or owner metadata; user stories have no identifiers                                |
| 5 Evidence                | Inventory in `02`; `prs/07` stories inside capability rows                                                    |
| 6 Affected documents      | all                                                                                                           |
| 7 Affected modules        | none                                                                                                          |
| 8 Business impact         | Approval and change tracking is by file only                                                                  |
| 9 Technical impact        | Metadata missing                                                                                              |
| 10 Recommended correction | Add version and owner lines in a later documentation pass; give stories IDs when stories are needed for tests |
| 11 Required approval      | Owner                                                                                                         |
| 12 Verification criteria  | Inventory shows version and owner for every document                                                          |
| Remediation action class  | DOCUMENTATION CORRECTION                                                                                      |
| Priority and owner        | P4; Architecture owner                                                                                        |
| Status                    | OPEN                                                                                                          |

### VF-19 The first-round set (16 files at the top of `docs/assistant/`) recommended specific technologies and is superseded; only the README carried a notice

| Item                      | Content                                                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-19                                                                                                                                                |
| 2 Category                | Documentation                                                                                                                                        |
| 3 Severity                | INFORMATIONAL                                                                                                                                        |
| 4 Description             | The first-round set (16 files at the top of `docs/assistant/`) recommended specific technologies and is superseded; only the README carried a notice |
| 5 Evidence                | `docs/assistant/01..16` content; Prompt 00 technology rule                                                                                           |
| 6 Affected documents      | root files                                                                                                                                           |
| 7 Affected modules        | none                                                                                                                                                 |
| 8 Business impact         | Risk of using withdrawn recommendations                                                                                                              |
| 9 Technical impact        | None after notice                                                                                                                                    |
| 10 Recommended correction | Added a superseded notice to each of the 16 files (applied)                                                                                          |
| 11 Required approval      | none                                                                                                                                                 |
| 12 Verification criteria  | Each file starts with the notice                                                                                                                     |
| Remediation action class  | DOCUMENTATION CORRECTION                                                                                                                             |
| Priority and owner        | P4; Architecture owner                                                                                                                               |
| Status                    | CORRECTED 2026-11-18                                                                                                                                 |

### VF-20 The three excluded products are named only in exclusion statements (Prompt 02 layer 06 required listing them)

| Item                      | Content                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-20                                                                                                         |
| 2 Category                | Scope                                                                                                         |
| 3 Severity                | INFORMATIONAL                                                                                                 |
| 4 Description             | The three excluded products are named only in exclusion statements (Prompt 02 layer 06 required listing them) |
| 5 Evidence                | `arch/01`, `arch/02`, `arch/07`, `arch/14`, `prs/02` PD-02, `decisions/README.md`                             |
| 6 Affected documents      | as listed                                                                                                     |
| 7 Affected modules        | none                                                                                                          |
| 8 Business impact         | None                                                                                                          |
| 9 Technical impact        | None: no requirement, component, contract or test refers to them                                              |
| 10 Recommended correction | No action                                                                                                     |
| 11 Required approval      | none                                                                                                          |
| 12 Verification criteria  | Text scan shows no other mention                                                                              |
| Remediation action class  | NO ACTION REQUIRED                                                                                            |
| Priority and owner        | P5; Architecture owner                                                                                        |
| Status                    | OPEN                                                                                                          |

### VF-21 MOD-007 has no primary functional requirement; it is an enabling port

| Item                      | Content                                                                    |
| ------------------------- | -------------------------------------------------------------------------- |
| 1 Finding ID              | VF-21                                                                      |
| 2 Category                | Decomposition                                                              |
| 3 Severity                | INFORMATIONAL                                                              |
| 4 Description             | MOD-007 has no primary functional requirement; it is an enabling port      |
| 5 Evidence                | `modules/18` coverage                                                      |
| 6 Affected documents      | modules/18                                                                 |
| 7 Affected modules        | MOD-007                                                                    |
| 8 Business impact         | None                                                                       |
| 9 Technical impact        | Enabling module justified by NF-01, NF-06, NF-14 and the provider decision |
| 10 Recommended correction | Keep; note justification in the catalogue                                  |
| 11 Required approval      | none                                                                       |
| 12 Verification criteria  | n/a                                                                        |
| Remediation action class  | NO ACTION REQUIRED                                                         |
| Priority and owner        | P5; Architecture owner                                                     |
| Status                    | OPEN                                                                       |

### VF-22 The Prompt 03 completion message stated 137 responsibilities; the document `modules/03` states 111, and 111 is correct

| Item                      | Content                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1 Finding ID              | VF-22                                                                                                                  |
| 2 Category                | Reporting accuracy                                                                                                     |
| 3 Severity                | INFORMATIONAL                                                                                                          |
| 4 Description             | The Prompt 03 completion message stated 137 responsibilities; the document `modules/03` states 111, and 111 is correct |
| 5 Evidence                | `modules/03` header                                                                                                    |
| 6 Affected documents      | none (message only)                                                                                                    |
| 7 Affected modules        | none                                                                                                                   |
| 8 Business impact         | None                                                                                                                   |
| 9 Technical impact        | Chat report misstatement; documents consistent                                                                         |
| 10 Recommended correction | Use 111                                                                                                                |
| 11 Required approval      | none                                                                                                                   |
| 12 Verification criteria  | n/a                                                                                                                    |
| Remediation action class  | NO ACTION REQUIRED                                                                                                     |
| Priority and owner        | P5; Architecture owner                                                                                                 |
| Status                    | OPEN                                                                                                                   |

## 2. Existing open items referenced (not duplicated)

| ID    | Where recorded | Severity | Subject                                          |
| ----- | -------------- | -------- | ------------------------------------------------ |
| KC-03 | contracts/20   | MEDIUM   | No causation reference in the event envelope     |
| KC-04 | contracts/20   | MEDIUM   | No balance-changed or generic completion event   |
| KC-05 | contracts/20   | MEDIUM   | No assistant event consumers                     |
| KC-06 | contracts/20   | MEDIUM   | PO and goods-receipt aggregate read port missing |
| KC-07 | contracts/20   | LOW      | No cancel or revoke route                        |
| KC-08 | contracts/20   | MEDIUM   | Approval event names collide with M02            |
| KC-09 | contracts/20   | MEDIUM   | Notification kinds closed list                   |
| KC-10 | contracts/20   | LOW      | Event schema evolution untried                   |
| KC-11 | contracts/20   | MEDIUM   | Cross-schema SQL reads (CR-53, 70, 75, 87)       |
| KC-13 | contracts/20   | LOW      | No user-context endpoint                         |
| KC-15 | contracts/20   | LOW      | No tool catalogue endpoint                       |
| SI-03 | security/01    | MEDIUM   | Encryption at rest unverified                    |
| SI-04 | security/01    | MEDIUM   | Audit chain and retention                        |
| SI-05 | security/01    | MEDIUM   | Per-instance rate limits                         |
| SI-06 | security/01    | MEDIUM   | No single scope enforcement point                |
| SI-07 | security/01    | MEDIUM   | Read tool reach to users, settings               |
| SI-09 | security/01    | MEDIUM   | Argument provenance feasibility                  |
| SI-11 | security/01    | MEDIUM   | Stale authorization window                       |
| MD-01 | modules/17     | MEDIUM   | Owner names                                      |
| MD-04 | modules/17     | MEDIUM   | PO/GRN read port request                         |
| MD-05 | modules/17     | MEDIUM   | Storage for knowledge and memory                 |
| PD-01 | prs/02         | MEDIUM   | Approved roadmap file not supplied               |
| PD-07 | decisions      | LOW      | Retention values decided; audit retention open   |

## 3. Remediation priority list

| Order | Item                  | Action class                                                    | Owner                             |
| ----- | --------------------- | --------------------------------------------------------------- | --------------------------------- |
| 1     | VF-01 (HIGH)          | SECURITY DECISION REQUIRED; ARCHITECTURE DECISION REQUIRED      | Security Lead, Architecture owner |
| 2     | VF-02 (HIGH)          | ARCHITECTURE DECISION REQUIRED; IMPLEMENTATION DEPENDENCY       | M15 owner                         |
| 3     | VF-03 (HIGH)          | BUSINESS OWNER APPROVAL REQUIRED                                | Owner, Data Protection Owner      |
| 4     | VF-04 (MEDIUM)        | SECURITY DECISION REQUIRED                                      | Security Lead                     |
| 5     | VF-05 (MEDIUM)        | ARCHITECTURE DECISION REQUIRED                                  | Architecture owner                |
| 6     | VF-06 (MEDIUM)        | CONTRACT CORRECTION                                             | Assistant Platform Lead           |
| 7     | VF-07 (MEDIUM)        | CONTRACT CORRECTION                                             | Architecture owner                |
| 8     | VF-09 (MEDIUM)        | CONTRACT CORRECTION                                             | Assistant Platform Lead           |
| 9     | VF-10 (MEDIUM)        | IMPLEMENTATION DEPENDENCY                                       | M02 module owner                  |
| 10    | VF-11 (MEDIUM)        | IMPLEMENTATION DEPENDENCY                                       | Assistant Platform Lead           |
| 11    | VF-08 (MEDIUM)        | CONTRACT CORRECTION; BUSINESS OWNER APPROVAL REQUIRED (targets) | Quality Lead                      |
| 12    | VF-12 (MEDIUM)        | ARCHITECTURE DECISION REQUIRED                                  | Platform Operations Owner         |
| 13    | VF-13 (LOW)           | DOCUMENTATION CORRECTION                                        | Architecture owner                |
| 14    | VF-23 (LOW)           | CONTRACT CORRECTION                                             | Architecture owner                |
| 15    | VF-16 (LOW)           | DOCUMENTATION CORRECTION                                        | Architecture owner                |
| 16    | VF-17 (LOW)           | DOCUMENTATION CORRECTION                                        | Architecture owner                |
| 17    | VF-18 (LOW)           | DOCUMENTATION CORRECTION                                        | Architecture owner                |
| 18    | VF-20 (INFORMATIONAL) | NO ACTION REQUIRED                                              | Architecture owner                |
| 19    | VF-21 (INFORMATIONAL) | NO ACTION REQUIRED                                              | Architecture owner                |
| 20    | VF-22 (INFORMATIONAL) | NO ACTION REQUIRED                                              | Architecture owner                |

## 4. Corrections already applied (non-destructive, unambiguous)

| Finding | Change                                                             |
| ------- | ------------------------------------------------------------------ |
| VF-14   | `contracts/15` conflict IDs renamed `DC-nn` to `OC-nn` with a note |
| VF-15   | `prs/15` and `prs/16` gating text updated to the decision record   |
| VF-19   | Superseded notice added to the 16 first-round files                |
