# Owner Decision Register (Prompt 10)

Update 2026-11-19: the owner approved the recommended option of each item ("all recommended approved hai"), except that VF-03 stays open (needs approver and terms), MD-03 needs measurements, and WP-F4 needs an idle limit. See `decisions/README.md`. Statuses below are as of Prompt 10 and are not rewritten.

Scope: AGRO 360 AI only. Source texts were read from the repository; nothing here is an approved decision. Every recommendation is an engineering proposal and stays `PENDING OWNER APPROVAL` until the named authority approves it in writing. Original records are not rewritten.

Sources: findings VF-01, 02, 03, 04, 06, 10 in `validation/16-prioritized-remediation-register.md` (each also in `governance/03-remediation-closure-report.md` and `governance/13-implementation-entry-criteria.md`); MD-03 and MD-08 in `implementation/IMPLEMENTATION_RISKS_AND_BLOCKERS.md`; owner decisions already made in `decisions/README.md`. All eight were located. The original MD-03 and MD-08 records are one-line entries only (title, owner, package); their wider description comes from the work package catalogue and `docs/ci.md`.

## Summary

| ID    | Title (original)                                                                              | Category                 | Approval authority (original)                 | Status                 | Recommendation (proposal only)                                        |
| ----- | --------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------- | ---------------------- | --------------------------------------------------------------------- |
| VF-01 | Enforcement point of server-side approval for chat writes undefined                           | C security               | Owner (security and architecture)             | PENDING OWNER APPROVAL | Option 1: API-layer execute step                                      |
| VF-02 | `ai.approval` needs a recommendation id, so chat proposals have no approval record            | C governance, data       | Owner (data design); migration approval later | PENDING OWNER APPROVAL | Decide after VF-01; no migration in this phase                        |
| VF-03 | No approver, terms or residency decision for the external reasoning service                   | C privacy                | Business owner, Data Protection Owner         | PENDING OWNER APPROVAL | Needs information, not a yes; name approver and record terms          |
| VF-04 | `add_customer`: owner says confirmation; documents say server-side approval for Class C       | B and C                  | Owner                                         | PENDING OWNER APPROVAL | Option 1: keep Class C with approval (the stricter, documented level) |
| VF-06 | 15 proposed error codes absent from the platform's error map; VALIDATION vs VALIDATION_FAILED | A (contract owner signs) | Contract owner, Assistant Platform Lead       | PENDING OWNER APPROVAL | Map to existing codes; new code only with a status mapping            |
| VF-10 | Requiring `ai.assistant.use` locks out roles that lack it until the seed grants it            | C permissions            | M02 module owner                              | PENDING OWNER APPROVAL | Grant first, then require (product decision 3 already says grant)     |
| MD-03 | Numeric caps and timeouts after measurement                                                   | A (after measurement)    | Assistant Platform Lead                       | PENDING OWNER APPROVAL | Measure first; no number is proposed here                             |
| MD-08 | Which CI gate runs assistant tests                                                            | A                        | Engineering lead                              | PENDING OWNER APPROVAL | Option 1: no workflow change (unit gate plus post-merge gate)         |

Nothing is `APPROVED` or `REJECTED`. No approval was collected in this execution.

## Register entries

Fields 1 to 20 are given in the order requested. "Closure evidence" lists what must exist before the decision can be marked closed.

### VF-01 Enforcement point of server-side approval for chat writes

1. ID: VF-01. 2. Title: above. 3. Source: validation/16 (HIGH, P1, OPEN); owner decision 1 (ADR-AR-07, option A).
2. Problem: Under option A the browser calls the owner's endpoints with the person's token. Those endpoints check permission and idempotency only. The approval token exists only in `modules/ai/src/domain/approval.ts` and `ai-actions.controller.ts`. Nothing verifies an approval before `POST /customers` or `POST /receipts`.
3. Business: a modified client could run a chat write without the approval the owner requires. 6. Technical: no component verifies approval before the owner endpoint. 7. Security/privacy: tamper, replay and bypass tests ST-15 and ST-16 cannot be written. 8. UX: adds or removes a server step behind the confirmation card.
4. Dependencies: VF-02, VF-04; WP-T3a, T3d, F3, T10a (done).
5. Options (original): (1) an assistant execute step in the API layer that verifies the approval and invokes the owning module's public port in-process under the person's request context, with no new credential and no owner endpoint change; (2) accept browser-only confirmation for the two writes.
6. Advantages: (1) approval is enforced, tests ST-15 and ST-16 become possible; (2) nothing to build. 12. Disadvantages: (1) new server code in the assistant boundary and a decision on the approval record (VF-02); (2) contradicts owner decision 4 for `record_payment` (server-side approval) and leaves bypass open.
7. Risks: (1) in-process call must not widen permission; (2) unauthorised payment from a modified client. 14. Reversibility: (1) moderate (code, and a migration if VF-02 requires one); (2) easy to reverse later.
8. Recommendation: option 1, at least for `record_payment`, because decision 4 already requires server-side approval for it. Evidence: validation/16 and decisions/README item 4. This is a proposal.
9. Owner role: Security Lead and Architecture owner. 17. Status: PENDING OWNER APPROVAL. 18. Rationale: none recorded yet.
10. Affected WPs: WP-T3b. 20. Closure evidence: a written decision naming the enforcement point; tamper, replay and bypass tests defined against it.

### VF-02 Approval record for chat proposals

1. VF-02. 3. Source: validation/16 (HIGH, P1, OPEN).
2. Problem: `ai.approval.recommendation_id` is NOT NULL with a composite foreign key (`database/migrations/0055_m15_ai_foundation.sql`), so a chat proposal has no approval record to use.
3. Business: chat write approvals cannot be recorded in the existing store. 6. Technical: a later migration is needed (not allowed in any phase so far). 7. Security: approvals for chat would be unrecorded, so unauditable. 8. UX: none directly.
4. Dependencies: VF-01 first; migration approval later.
5. Options: the source gives one correction: decide the proposal and approval record for non-recommendation actions, with a separate approved migration later. Newly proposed, for discussion only: (a) widen the existing store with a nullable link, (b) a separate chat-approval record, (c) none, if VF-01 option 2 is chosen.
6. to 14. (a) reuses one store but alters an approved table; (b) leaves the old table intact but adds a second store; (c) nothing built but nothing recorded. Risks: any migration touches forced row-level security and needs its own review. Reversibility: a migration is hard to reverse once data exists.
7. Recommendation: do not decide before VF-01; if VF-01 option 1 is chosen, decide the data design then. 16. Owner: M15 owner. 17. PENDING OWNER APPROVAL. 19. WP-T3b. 20. Approval of a chat proposal can be stored and verified in a disposable-database test.

### VF-03 External reasoning service: approver, terms, residency

1. VF-03. 3. Source: validation/16 (HIGH, P1); security SI-01, SI-02; contracts KC-14; owner decision 2 (external processing allowed only for minimised, classified data after a notice; provider choice and terms undecided).
2. Problem: no approver, terms or residency decision exists; speech and vision processor terms are also unknown.
3. Business: no feature that sends business data outside the platform can be released. 6. Technical: the response contract is capability-level only. 7. Privacy: personal data off by default; terms, retention and residency unknown. 8. UX: the notice shown before external processing.
4. Dependencies: none inside the repository.
5. Options: the source gives no options, only the correction "record approver, terms, retention and residency before any release that sends data out". No option is invented here.
6. to 14. Not applicable. Reversibility: a recorded decision can be amended.
7. Recommendation: this needs information, not a yes. Name the approver and record the terms. 16. Owner: Business owner and Data Protection Owner. 17. PENDING OWNER APPROVAL. 19. Release gate for any data-out feature (all assistant release work); it does not block local engineering. 20. A dated record naming approver, terms, retention and residency.

### VF-04 `add_customer` control level

1. VF-04. 3. Source: validation/16 (P2); decisions/README item 4.
2. Problem: item 4 says `add_customer` needs confirmation; FR-ACT-05, SEC-ACT-04, the capability matrix and the tool classification make every Class C action need server-side approval, and `add_customer` is Class C. Two control levels exist for one tool.
3. Business: either a lower control than documented is intended or the decision text is incomplete. 6. Technical: the catalogue holds `tier: null` for `add_customer` pending this decision. 7. Security: a customer record is business data with personal data. 8. UX: a confirmation card today.
4. Dependencies: VF-01, VF-02.
5. Options (original): (1) `add_customer` stays Class C with approval; (2) it is reclassified (for example a Class B-like confirmation) and the documents are updated.
6. (1) consistent with every security document; (2) matches the decision text and today's behaviour. 12. (1) adds the server step for a low-risk write; (2) edits approved documents and weakens the stated rule. 13. Risk: (1) over-control; (2) a precedent for lowering Class C. 14. Reversibility: both reversible by document and code change.
7. Recommendation: option 1, because it is the documented level and the safer default; the owner may prefer option 2 as it is their own earlier text. 16. Owner: Product owner with Security Lead. 17. PENDING OWNER APPROVAL. 19. WP-T3b. 20. A written choice and updated documents or a recorded confirmation.

### VF-06 Error code vocabulary (and `contractVersion`)

1. VF-06. 3. Source: validation/16 (MEDIUM, P2); CR-023; governance/08.
2. Problem: 15 codes in the API catalogue do not exist in the platform's error map while equivalents do (examples: APPROVAL_INVALID versus AI_APPROVAL_INVALID, MODEL_UNAVAILABLE versus ASSISTANT_UNAVAILABLE, EXPIRED versus RECOMMENDATION_EXPIRED); VALIDATION and VALIDATION_FAILED both appear. Listed new codes: AMBIGUOUS, APPROVAL_INVALID, EXPIRED, MALFORMED, MODEL_UNAVAILABLE, NONE_FOUND, PARTIAL, PROHIBITED, REJECTED, RESTRICTED_CONTENT, TAMPERED, TIMEOUT, TOO_LATE, UNAVAILABLE, VERIFY_FAILED. The optional `contractVersion` response field is a separate non-breaking change request that has not been approved (Prompt 09 limitation 2).
3. Business: clients and tests would meet two vocabularies. 6. Technical: inconsistent error handling. 7. Security: none. 8. UX: none directly.
4. Dependencies: part of WP-T9.
5. Options (original): map each proposed code to an existing code where one exists; introduce a new code only with a status mapping.
6. to 14. Mapping keeps one vocabulary and changes documents only; a new code needs an entry in the status map in code. Reversibility: documents easy; a shipped code is hard to remove.
7. Recommendation: map to existing codes (engineering can prepare the full table from `apps/api/src/http.ts`, not done in this phase). 16. Owner: Contract owner (Assistant Platform Lead). 17. PENDING OWNER APPROVAL. 19. WP-T9. 20. An approved mapping table and a change request for the contract baseline.

### VF-10 Chat permission and the identity seed

1. VF-10. 3. Source: validation/16 (MEDIUM, P2); owner decision 3 (chat requires `ai.assistant.use`; Cashier, HR Manager, Field Officer and Auditor receive it by default).
2. Problem: requiring `ai.assistant.use` for chat while those four roles do not hold it would lock them out until the identity seed grants it. Today the gate is `identity.session.view`.
3. Business: users lose the assistant at rollout. 6. Technical: ordering of the seed change and the permission tightening. 7. Security: the permission list of four roles changes. 8. UX: lock-out if done in the wrong order.
4. Dependencies: M02 owner approval; touches MOD-006 and MOD-016.
5. Options (original): sequence grant first, then require, with the M02 owner approving the seed change. Only one option is given; a newly proposed alternative is to leave the gate unchanged (no tightening), which keeps today's behaviour.
6. to 14. Grant-then-require matches decision 3; leaving it unchanged avoids any permission change but ignores decision 3. Prompt 09 evidence: a role-matrix test shows the cashier lacks `ai.assistant.use` today.
7. Recommendation: grant first, then require, as one approved change with a test that each role can chat. 16. Owner: M02 module owner. 17. PENDING OWNER APPROVAL. 19. Chat permission change; identity seed. 20. Test: each role can chat after the change.

### MD-03 Numeric caps and timeouts after measurement

1. MD-03. 3. Source: implementation/IMPLEMENTATION_RISKS_AND_BLOCKERS (owner: Assistant Platform Lead; package WP-T2b; "packages stay gated"); catalogue field 12.
2. Problem: no cap on tool calls per turn or per conversation, and timeouts, beyond the existing values (40 messages, 120,000 characters, 1024 answer tokens, 30 requests per minute, 60 s and 90 s timeouts). The title says values are set after measurement; no measurement exists.
3. Business: cost and abuse exposure. 6. Technical: loops of tool calls are unbounded server-side. 7. Security: denial-of-wallet. 8. UX: too low a cap breaks long tasks.
4. Dependencies: measurement data.
5. Options: the source gives none; only "after measurement". No number is proposed.
6. Recommendation: collect measurements from the existing counters, then propose values. 16. Owner: Assistant Platform Lead. 17. PENDING OWNER APPROVAL. 19. WP-T2b follow-up. 20. Approved values with the measurement behind them.

### MD-08 CI gate for assistant tests

1. MD-08. 3. Source: implementation/IMPLEMENTATION_RISKS_AND_BLOCKERS (Engineering lead, WP-F0); catalogue and change budget ("new CI job needs approval MD-08"); `docs/ci.md`.
2. Problem: whether assistant tests run in the required gate or the post-merge gate.
3. Business: speed of merges versus protection of main. 6. Technical (verified in `docs/ci.md`): only `Gate: unit tests` can be required; the integration and end-to-end gate runs after the merge and cannot be a required check. 7. Security: tests on the security paths. 8. UX: none.
4. Options (original): required gate or post-merge gate. Evidence: Prompt 09's 31 unit tests are in the unit run (604 counted by `npm run test:unit`) and so already run in the required gate; the 11 integration tests need a database and can only run post-merge.
5. to 14. Required gate: earlier signal but impossible for database tests without a new job. Post-merge: no change, red result is an alert. Reversibility: workflow changes are easy to revert.
6. Recommendation: no workflow change (option "post-merge for integration, required gate for unit tests, as it already works"). 16. Owner: Engineering lead. 17. PENDING OWNER APPROVAL. 19. WP-F0 and any later package that adds integration tests. 20. The Engineering lead's written confirmation.

## What can proceed without these decisions

Engineering that does not depend on any of the eight: documentation drafts (WP-T9 change requests, once started), measurement for MD-03, and the F4 wiring analysis. Nothing else is started in this phase.
