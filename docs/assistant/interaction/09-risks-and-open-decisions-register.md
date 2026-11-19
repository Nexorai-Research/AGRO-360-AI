# 09 Risks and Open Decisions Register

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

## Owner authorisations of Prompt 11F (2026-11-19)

| ID    | Authorisation                                                                                                  | Note                                                                         |
| ----- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| OA-01 | WP-I17 is authorised as the highest-priority corrective work package                                           | Implementation gated by ACR-010                                              |
| OA-02 | The confirmation defect is a security incident for investigation and triage, not a confirmed production breach | Exposure and non-exposure are both unclaimed; P1 to P4 in `14`               |
| OA-03 | WP-I17 may proceed without WP-T6a and WP-F4                                                                    | Waiver for WP-I17 only                                                       |
| OA-04 | The existing test expectation that haan karo confirms an action is replaced                                    | Done only by WP-I17 after ACR-010 approval; no test is changed in this phase |
| OA-05 | Unambiguous typed or spoken negative intent may cancel a pending action and can never confirm it               |                                                                              |
| OA-06 | Ambiguous input leaves the proposal pending                                                                    |                                                                              |
| OA-07 | Only deliberate activation of the confirmation control, including accessible keyboard activation, confirms     |                                                                              |
| OA-08 | Panel closure, cancellation and session expiry invalidate a pending confirmation                               | Expiry uses the 30-minute limit of D-I03 once WP-I07 wires the session       |

These authorisations are not an approval of ACR-010.

## Resolved decisions

| ID    | Decision                 | Status                   | Value                                                                                                                                                                                                                       | Date       |
| ----- | ------------------------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| D-I01 | Mixed-autonomy policy    | APPROVED (product owner) | Reads, navigation and draft preparation automatic when authorised; every business write needs confirmation; financial, approval and irreversible actions need explicit confirmation; a draft is not an executed transaction | 2026-11-19 |
| D-I03 | WP-F4 session idle limit | APPROVED (product owner) | 30 minutes (1,800,000 ms) of inactivity; session idle only, not a request, voice-processing or execution timeout; expiry never executes, approves or retries an action                                                      | 2026-11-19 |

The Prompt 10 records (`decisions/README.md`, `closure/`) still show the idle limit as pending because they belong to the baseline manifest record set and were not edited; this document is the record of the approval until the owner decides how to carry it into them.

## Open decisions (Prompt 11, pending unless marked APPROVED)

| ID    | Decision                                                                                                  | Authority                                 | Packages                                               | Status                 | Proposal                           |
| ----- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------ | ---------------------- | ---------------------------------- |
| D-I01 | Mixed-autonomy policy: which actions may run automatically                                                | Product owner with Security Lead          | WP-I12, WP-I06, WP-I08, WP-I09, WP-I13, WP-I14, WP-I16 | APPROVED               | as approved                        |
| D-I02 | Language scope of the assistant                                                                           | Product owner                             | WP-I04, WP-I05, WP-I06, WP-I08, WP-I09, WP-I15         | APPROVED               | as approved                        |
| D-I03 | WP-F4 session idle limit                                                                                  | Product owner                             | WP-I07, WP-I10, WP-F4                                  | APPROVED               | 30 minutes (APPROVED)              |
| D-I04 | Speech processing location and processor                                                                  | Business owner and Data Protection Owner  | WP-I03, WP-I06, WP-I08, WP-I09, WP-I13, WP-I16         | APPROVED               | as approved                        |
| D-I05 | What resume means after an interruption                                                                   | Product owner                             | WP-I08                                                 | PENDING OWNER APPROVAL | 1 (simplest, no stale-answer risk) |
| D-I06 | Measurement-dependent targets (cycle time, interruption latency, recognition accuracy, evaluation counts) | Product owner and Assistant Platform Lead | WP-I03, WP-I05, WP-I06, WP-I08, WP-I15                 | PENDING OWNER APPROVAL | 1                                  |
| D-I07 | Accessibility conformance level                                                                           | Product owner                             | WP-I11                                                 | PENDING OWNER APPROVAL | owner to state                     |
| D-I08 | Device and browser matrix                                                                                 | Product owner and Engineering lead        | WP-I06, WP-I15                                         | PENDING OWNER APPROVAL | owner to state                     |
| D-I09 | Recording input mode and language for audit and metrics                                                   | Security Lead and Architecture owner      | WP-I13, WP-I14                                         | PENDING OWNER APPROVAL | 1                                  |

### D-I01 Mixed-autonomy policy: which actions may run automatically

APPROVED by the owner on 2026-11-19. Policy: (1) authorised read operations may execute automatically; (2) authorised navigation may execute automatically; (3) draft preparation may execute automatically; (4) every business write requires user confirmation; (5) financial actions require explicit confirmation; (6) approval actions require explicit confirmation; (7) irreversible actions require explicit confirmation. A generated draft is not an executed business transaction. This keeps owner decisions 4 and 5 (every chat write is confirmed; a tap, never a spoken yes) and FR-VOI-10; it extends automatic execution from reads and navigation to drafts.

Options: Approved: automatic for reads, navigation and drafts; confirmation for every business write; explicit confirmation for financial, approval and irreversible actions.

Status: APPROVED. Authority: Product owner with Security Lead. Affected packages: WP-I12, WP-I06, WP-I08, WP-I09, WP-I13, WP-I14, WP-I16. Approved value: as approved.

### D-I02 Language scope of the assistant

APPROVED by the owner on 2026-11-19. Policy: English, Hindi and Marathi are committed assistant-quality languages; Hinglish input understanding and testing are mandatory; all existing application languages are preserved; a clear fallback is provided wherever assistant capability is unavailable for a language; assistant-quality support is not claimed for unverified languages. This is option 2 of the earlier proposal (no regression; the quality promise is limited to the committed languages).

Options: Approved: commit to three languages plus mandatory Hinglish input, preserve all existing application languages, fallback elsewhere, no unverified claims.

Status: APPROVED. Authority: Product owner. Affected packages: WP-I04, WP-I05, WP-I06, WP-I08, WP-I09, WP-I15. Approved value: as approved.

### D-I03 WP-F4 session idle limit

APPROVED by the owner on 2026-11-19: a WP-F4 assistant session expires after 30 minutes of inactivity (1,800,000 ms). This is a session idle limit only: it is not a request timeout, a voice-processing timeout or a business-action execution timeout, and expiry never executes, approves or retries an interrupted business action. Option C (conversation kept on close, pending confirmations cancelled on close, hints dropped on navigation) was approved earlier. WP-F4 stays unconnected until WP-I07 is explicitly authorised.

Options: Approved value: 30 minutes.

Status: APPROVED. Authority: Product owner. Affected packages: WP-I07, WP-I10, WP-F4. Approved value: 30 minutes (APPROVED).

### D-I04 Speech processing location and processor

APPROVED by the owner on 2026-11-19. Policy: the existing browser-native speech capability (browser speech recognition and speech synthesis) remains the planning baseline; no new speech provider without separate owner approval; no server-side audio processing without separate owner approval; browser and vendor processing behaviour, privacy, retention and applicable terms must be verified; unverified capabilities remain gated. This approval does not certify that browser or vendor privacy or processing terms have been verified: they are OPEN (see 06, items V3 to V6).

Options: Approved: browser-native baseline; separate approval for any new provider or server-side audio processing; verification of vendor behaviour and terms required before any claim.

Status: APPROVED. Authority: Business owner and Data Protection Owner. Affected packages: WP-I03, WP-I06, WP-I08, WP-I09, WP-I13, WP-I16. Approved value: as approved.

### D-I05 What resume means after an interruption

FR-VOI-03 defines stop and cancel. The requirement set does not define resuming an interrupted answer or turn.

Options: 1 No resume: the person asks again. 2 Offer to repeat the last answer. 3 Resume a half-spoken answer from where it stopped.

Required authority: Product owner. Affected packages: WP-I08. Recommendation (a proposal, not approved): 1 (simplest, no stale-answer risk).

### D-I06 Measurement-dependent targets (cycle time, interruption latency, recognition accuracy, evaluation counts)

The existing code comment states a 2.5 second voice-cycle goal, but PD-12 leaves targets open and no measurement exists. No threshold is set here.

Options: 1 Measure on the device matrix, then propose targets.

Required authority: Product owner and Assistant Platform Lead. Affected packages: WP-I03, WP-I05, WP-I06, WP-I08, WP-I15. Recommendation (a proposal, not approved): 1.

### D-I07 Accessibility conformance level

NF-07 requires keyboard, screen reader, contrast, caption and reduced-motion support without naming a level (PD-12).

Options: 1 The owner names a level. 2 Meet the listed needs and record results without a level.

Required authority: Product owner. Affected packages: WP-I11. Recommendation (a proposal, not approved): owner to state.

### D-I08 Device and browser matrix

Recognition support differs between browsers; the supported set is not defined (the UI says voice needs Chrome or Edge).

Options: 1 Owner lists devices and browsers.

Required authority: Product owner and Engineering lead. Affected packages: WP-I06, WP-I15. Recommendation (a proposal, not approved): owner to state.

### D-I09 Recording input mode and language for audit and metrics

The decision log has no field for mode or language; adding one is a schema change (not authorised) and sending browser events to server metrics needs a new endpoint.

Options: 1 Keep both browser-local only; no change. 2 Add an optional field and migration through a change request.

Required authority: Security Lead and Architecture owner. Affected packages: WP-I13, WP-I14. Recommendation (a proposal, not approved): 1.

## Carried open decisions (not resolved here)

| ID        | Item                                                                           | Status                                                                                       |
| --------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| VF-03     | Reasoning service approver, terms, retention, residency                        | OPEN, needs information                                                                      |
| SI-02     | Speech and vision processor terms                                              | OPEN                                                                                         |
| ADR-AR-12 | Speech processing location                                                     | Settled as a baseline by D-I04 (browser-native). Vendor behaviour and terms: OPEN (V3 to V6) |
| V3-V6     | Browser and vendor processing, transmission, retention, terms, consent wording | OPEN, documentary evidence needed                                                            |
| PD-12     | Latency, accessibility levels, measurement targets                             | OPEN                                                                                         |
| MD-03     | Numeric caps and timeouts after measurement                                    | OPEN                                                                                         |
| ACR-003   | 10 error codes without verified mapping                                        | OPEN                                                                                         |

## Conflict check (resolved by D-I01)

The earlier concern was that "Mixed autonomy" could mean automatic writes, which would conflict with owner decisions 4 and 5 and FR-VOI-10. D-I01 settles it: only reads, navigation and drafts are automatic; every business write needs confirmation. There is no remaining conflict. One point stays open: a draft is stored by the owning module as a record, so the draft rule (no effect on ledgers, stock, balances, payments or approvals, not posted, discardable) is checked for each draft tool before it is catalogued.

## Delivery risks

| #   | Risk                                                                                                                                                                                                                                                                          | Likelihood                | Impact | Mitigation                                                                                                                                                                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | Marathi and Hinglish recognition is poor on the browser-native capability                                                                                                                                                                                                     | Unknown                   | High   | Measure first (WP-I15, WP-I06); decision D-I04 only after data                                                                                                                 |
| R2  | Language commitment is read as removing or degrading existing languages, or as a claim for all 23                                                                                                                                                                             | Low                       | Medium | D-I02 approved: preservation test (L17), fallback tests (L8), claim review (G16)                                                                                               |
| R3  | WP-F4 wired before WP-I07 is explicitly authorised, or idle expiry confused with request or execution timeouts                                                                                                                                                                | Low                       | Medium | Package gate; separate parameters; expiry tests that assert nothing is executed, approved or retried                                                                           |
| R4  | A draft tool hides a business write, or the control table drifts from the code                                                                                                                                                                                                | Low                       | High   | Draft rule per tool, draft negative test, catalogue parity test, release gates G2, G3, G14                                                                                     |
| R5  | Consent or help text promises more than is known (for example that speech never leaves the device)                                                                                                                                                                            | Medium                    | High   | Wording only from verified facts (V3 to V6); gate G18                                                                                                                          |
| R9  | Browser vendor processes or retains audio in an unverified way                                                                                                                                                                                                                | Unknown                   | High   | Verification items, no claims, typing always available, gate G18                                                                                                               |
| R10 | VERIFIED DISCREPANCY (security incident under investigation, not a confirmed production breach): the existing assistant lets a typed or spoken yes, and phrases containing a negation, execute a pending add-customer or payment action; closing the panel does not cancel it | Present in the repository | High   | WP-I17 authorised first (OA-01); gated by ACR-010 independent Security Lead approval; no new write tool, hands-free or wake phrase before it; tests L21, L22; gates G19 to G21 |
| R11 | Production exposure unknown: deployed code may or may not match the repository, the write path may or may not have been used, unintended transactions may or may not exist                                                                                                    | Unknown                   | High   | Investigation P1 to P4 in `14`; no claim either way; gate G21                                                                                                                  |
| R12 | ACR-010 treated as approved because the product owner approved the corrective direction                                                                                                                                                                                       | Low                       | High   | The approval record in `14` states that only the independent Security Lead review and approval, by someone other than the requester, approves the change request; gate G20     |
| R13 | Client-side confirmation is treated as sufficient for production writes although the approved requirements need server-side approval (owner decision 4, VF-04, FR-ACT-05)                                                                                                     | Medium                    | High   | `16` section 2: writes blocked in production until WP-T3b; owner risk acceptance and blocking decision PENDING; gate G22                                                       |
| R6  | Device differences cause silent voice failures                                                                                                                                                                                                                                | Medium                    | Medium | Device matrix and WP-I09 notices                                                                                                                                               |
| R7  | Rule-based Hinglish grows unmanageable                                                                                                                                                                                                                                        | Medium                    | Low    | Table-driven cases, evaluation harness                                                                                                                                         |
| R8  | Plan and implementation drift from frozen baseline                                                                                                                                                                                                                            | Low                       | Medium | Change requests only; traceability                                                                                                                                             |
