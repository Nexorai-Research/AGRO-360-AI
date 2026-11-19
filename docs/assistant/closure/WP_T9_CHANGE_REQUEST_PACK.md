# WP-T9 Change Request Pack (step 1 of 4: prepared, not applied)

Work package: WP-T9 Contract correction pack (documentation, class C1, code changes out of scope). Owner instruction to start: "all approved aur start ek ek krke" (2026-11-19). Approved earlier: VF-06 (map to existing codes). The change control policy (`governance/10`) requires a change request with 14 items before any frozen file is edited, so this step prepares the requests and edits **no** frozen document. Applying them is step 2 and needs the approvals named below. IDs continue after ACR-002 (ACR-000 was retroactive).

Common to all requests: requesting owner is the Assistant Platform Lead (WP-T9); application source, schema, APIs and events of existing modules are not changed; rollback is reverting the document edit (hashes recorded before and after, per policy step 4); baseline moves from contracts v1.0 to a new minor version (`governance/12`).

| ACR     | Finding | Class (policy section 3) | Approval authority                            | Documents to edit                                    | Status                                                                  |
| ------- | ------- | ------------------------ | --------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| ACR-003 | VF-06   | NON-BREAKING CONTRACT    | Contract owner and every consumer owner       | contracts/05, 17 (error vocabulary)                  | Approved in principle by owner; table needs contract owner confirmation |
| ACR-004 | VF-05   | CROSS-MODULE             | Architecture owner and affected module owners | contracts/08, 09; modules/08, 09                     | Awaiting approval of its decision                                       |
| ACR-005 | VF-07   | CROSS-MODULE             | Architecture owner and affected module owners | contracts/02, 03, 05                                 | Awaiting approval; per-contract owner choices needed                    |
| ACR-006 | VF-09   | NON-BREAKING CONTRACT    | Architecture owner                            | arch/13, contracts/17, security/15 (SECURITY review) | Awaiting approval                                                       |
| ACR-007 | VF-23   | NON-BREAKING CONTRACT    | Architecture owner                            | contracts/01, 03                                     | Awaiting approval                                                       |
| ACR-008 | KC-03   | NON-BREAKING CONTRACT    | Architecture owner, outbox consumers' owners  | contracts/08, 20                                     | Awaiting approval                                                       |
| ACR-009 | KC-08   | NON-BREAKING CONTRACT    | Architecture owner                            | contracts/08, 20                                     | Awaiting approval                                                       |

## ACR-003 (VF-06) Error code vocabulary

Justification: clients and tests would meet two vocabularies. Requirements: API contract consistency. Modules: MOD-009, MOD-010. Contracts: API-A2 and every API entry that lists the codes. Security impact: none (status mapping only); approval-related codes touch the approval path, so the Security Lead reviews the rows marked (S). Data impact: none. Backward compatibility: none; documents change to match the platform, not the reverse. Testing: a documentation check that every code named in `contracts/05` exists in `apps/api/src/http.ts` STATUS. Risk: low, unlikely. Verification: that check passes.

Verified in `apps/api/src/http.ts`: existing codes `ASSISTANT_UNAVAILABLE` 502, `AI_TOOL_UNKNOWN` 404, `AI_TOOL_DENIED` 403, `AI_ARGS_INVALID` 400, `AI_APPROVAL_INVALID` 409, `AI_PAYLOAD_INVALID` 400, `RECOMMENDATION_EXPIRED` 409, `VALIDATION_FAILED` 400, and `VALIDATION` 422 (both validation codes exist in the platform; the catalogue should say which API uses which).

| Proposed code                                                                                                           | Proposed mapping                     | Basis                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| APPROVAL_INVALID                                                                                                        | AI_APPROVAL_INVALID (S)              | Example given in VF-06; code verified                                                                                                             |
| MODEL_UNAVAILABLE                                                                                                       | ASSISTANT_UNAVAILABLE                | Example given in VF-06; code verified; used by the live route                                                                                     |
| EXPIRED                                                                                                                 | RECOMMENDATION_EXPIRED (S)           | Example given in VF-06; code verified                                                                                                             |
| VALIDATION                                                                                                              | VALIDATION_FAILED for assistant APIs | VF-06 names the duplicate; contract owner states which status each API keeps (400 versus 422)                                                     |
| TAMPERED (S)                                                                                                            | candidate AI_APPROVAL_INVALID        | Not in VF-06; the contract owner confirms                                                                                                         |
| MALFORMED                                                                                                               | candidate AI_PAYLOAD_INVALID         | Not in VF-06; the contract owner confirms                                                                                                         |
| AMBIGUOUS, NONE_FOUND, PARTIAL, PROHIBITED, REJECTED, RESTRICTED_CONTENT, TIMEOUT, TOO_LATE, UNAVAILABLE, VERIFY_FAILED | no equivalent verified               | Each is either mapped by the contract owner to an existing code or introduced as a new code with a status mapping (VF-06 rule). Not guessed here. |

## ACR-004 (VF-05) Events versus module dependencies

Justification: 9 producer-consumer pairs lack a module contract and EV-A09 has its own producer as consumer. Decision to approve: event consumption is not a module dependency (notification only), and audit and outcome data travel by one path. Which path (call or event) is the Architecture owner's choice; none is made here. Security impact: audit path (SEC audit rules), so Security Lead review. Data impact: none. Compatibility: documents only. Testing: the dependency test in `tests/architecture` still passes; matrices agree. Risk: medium, low likelihood. Verification: no logical cycle through MOD-015, 016, 017 in the corrected matrices.

## ACR-005 (VF-07) One owner per contract

Justification: 5 of 14 data contracts (ADC-01, 03, 04, 09, 13) and 11 of 29 API contracts name more than one owner. Correction: name one owning module and list others as consumers or hosts. The choice of owner per contract belongs to the Architecture owner; the pack lists the contracts, not the owners. Security impact: ownership of audit and approval data (ADC-10) matters for isolation. Compatibility: documents only. Verification: a table with exactly one owner per contract.

## ACR-006 (VF-09) Failure matrix

Justification: failure documents lack classification, retry eligibility, audit requirement, data consistency and final status per scenario, and treat approval expiry only inside "invalid approval reference". Correction: adopt the consolidated matrix in `validation/12`. Security impact: approval expiry and audit requirement, so Security Lead review. Compatibility: documents only; ACR-003 and this request must agree on code names. Verification: every scenario has all five attributes; expiry is its own row.

## ACR-007 (VF-23) Authority class and branch scope

Justification: data contracts lack authority class (authoritative, derived, temporary, memory, cache) and branch scope although `contracts/01` section 3 defines them. Correction: add two rows to every data contract. Security impact: branch restriction is a tenant-and-branch isolation attribute. Data impact: documentation of existing data only. Verification: all 14 data contracts carry both rows; values come from existing documents, none invented.

## ACR-008 (KC-03) Causation reference

Justification: the event envelope (`OutboxMessage`) has no causation reference, so events cannot be traced to their cause. Source correction: carry `causationId` inside the payload as an additive field, or extend the envelope later (breaking only for relay code). This pack proposes the additive payload field, which changes no existing module. Security impact: traceability for audit. Compatibility: additive. Verification: assistant event payload definitions list `causationId`.

## ACR-009 (KC-08) Event name collision

Justification: `ApprovalRequested` and `ApprovalDecided` already belong to M02 (`modules/identity/src/application/approvals.ts`). Correction from the source: assistant events use the `Assistant` prefix. Compatibility: no existing event is touched. Verification: no event name in `contracts/08` equals an M02 event name.

## Next step (step 2, needs your yes)

Approve ACR-003 to ACR-009, with these choices still needing a person with the authority: the VF-06 rows marked candidate or unmapped, the VF-05 audit path, the VF-07 owner per contract. Then I apply the edits with before and after hashes and bump the contract baseline minor version. Nothing frozen has been edited yet.

## Step 2 result: applied 2026-11-19

Owner approval: "all recommended approved hai, apply karo". ACR-003 to ACR-009 were applied as appended sections (no earlier row changed) to 13 frozen files; the change log is in `governance/10` section 7; the new manifest is `governance/baseline-manifest-1.1.0.json` (baseline AST-BL-001 version 1.1.0, digest `663ca1604b47876aa1be42feb7c739c00766ba0d82e85d9ade36699ad9033178`); the 1.0.0 manifest is preserved. The manifest shows 14 files differing from 1.0.0: the 13 edited files and `decisions/README.md` (the approval record added earlier).

Still open after application: the 10 error codes with no verified mapping; TAMPERED and MALFORMED are candidates; the audit-path choice (call) and the single owners were taken from the recommended rule and can be changed by a further request.
