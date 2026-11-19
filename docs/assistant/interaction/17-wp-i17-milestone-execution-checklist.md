# 17 WP-I17 Milestone Execution Checklist

Status: **GOVERNANCE CHECKLIST, Prompt 11I. Documentation only: no source, test, schema, dependency, workflow or baseline was changed. No approval is performed or implied.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only.

## Milestone and actual status

Target milestone, in order: ACR-010 approval, then WP-I17 implementation, then security regression pass.

| Milestone step           | Actual status (evidence-based)                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| ACR-010 approval         | **YES (recorded 2026-11-19).** Owner approval in all three roles with confirmed declarations; limitations in `14`                            |
| WP-I17 implementation    | **IMPLEMENTED in the working tree (not committed, not pushed)**; automated evidence complete; regression evidence incomplete (see section 6) |
| Security regression pass | **NO.** Cannot run before the implementation exists                                                                                          |

**ACR-010 APPROVED — WP-I17 IMPLEMENTATION AUTHORISED (gates G19, G21 and G22 open; limitations recorded in `14`)**

## 1. Approval readiness summary (human approval packet)

### 1.1 What ACR-010 is and why

The existing assistant lets a typed or spoken word execute a pending add-customer or payment action. The confirmation button itself sends the text "yes" through the text classifier, which treats short phrases containing words such as ok, haan or karo as a confirmation, including negated phrases ("nahi karo", "mat karo"). A stale card can confirm a newer action, and closing the panel does not cancel a pending action. This breaks owner decision 5, FR-VOI-10 and the approved policy of D-I01. ACR-010 proposes the correction (WP-I17) as a SECURITY-CRITICAL change because it changes the assistant's approval boundary. Evidence: `13` sections 3 to 5 (code trace and parser output; not a recorded browser session).

### 1.2 The four categories

**A. Decisions already approved (preserved, not reopened)**

| Decision       | Content                                                                                                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OA-01 to OA-08 | WP-I17 highest priority; defect handled as an incident for triage, not a confirmed breach; WP-T6a and WP-F4 waived for WP-I17 only; `haan karo` test expectation to be replaced; unambiguous negatives may cancel and never confirm; ambiguity stays pending; only the control confirms; closure, cancellation and expiry invalidate |
| D-I01          | Mixed autonomy: reads, navigation, drafts automatic; every write confirmed; financial, approval and irreversible explicitly confirmed                                                                                                                                                                                                |
| D-I02          | English, Hindi, Marathi committed; Hinglish input mandatory; all application languages preserved; fallback; no unverified claims                                                                                                                                                                                                     |
| D-I03          | Session idle limit 30 minutes                                                                                                                                                                                                                                                                                                        |
| D-I04          | Browser-native speech baseline; no new provider or server-side audio without separate approval                                                                                                                                                                                                                                       |
| Prompt 10      | VF-01 option A (API-layer execute step), VF-04 (`add_customer` class C with approval), VF-06 mapping, VF-10 sequence, MD-08 no CI change, MD-03 measure first                                                                                                                                                                        |

**B. Proposed but not approved**

| Proposal                                                                                                                                           | Where          | Status                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------- |
| O1: state-transition model for input while a confirmation is pending, including the negative-phrase list per language                              | `16` section 1 | PROPOSED                                                |
| O4: ordinary versus explicit confirmation presentation requirements (visual design and single or two-step explicit confirmation at kickoff)        | `16` section 5 | PROPOSED                                                |
| O5: analysis that client-side confirmation is not sufficient for production writes, the blocked-operations list, and restricted non-production use | `16` section 2 | PROPOSED                                                |
| The detailed WP-I17 scope (snapshot, one idempotency key per proposal, branch on the payment card)                                                 | `03`, `14`     | PROPOSED within the approved direction; part of ACR-010 |
| Release gates G19 to G22 as written                                                                                                                | `10`           | PROPOSED                                                |

**C. Human approvals and actions still required**

| #   | Approval or action                                                                                                               | Who                            | Evidence that must be recorded                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| H1  | Name the Architecture Owner and the independent Security Lead (two different people; not the requester, preparer or implementer) | Owner                          | Written role assignment                                                                                   |
| H2  | Review A: classification of ACR-010                                                                                              | Architecture Owner             | Name, role, independence and conflict-of-interest declarations, evidence reference, date, decision (`14`) |
| H3  | Review B: independent review, checklist B1 to B13                                                                                | Independent Security Lead      | Same fields, findings, required remediation, decision (`14`)                                              |
| H4  | Final approval of ACR-010                                                                                                        | Owner, after H2 and H3         | Review C in `14`                                                                                          |
| H5  | Accept or change the O1 model and the negative-phrase list                                                                       | Reviewers and owner            | Recorded in `14`                                                                                          |
| H6  | O5: accept the interim residual risk, decide how production chat writes are blocked, approve the blocked-operations list         | Owner                          | Decision record (`16` section 2.7)                                                                        |
| H7  | O4: approve the confirmation design; single or two-step explicit confirmation                                                    | Owner at kickoff               | Design approval record                                                                                    |
| H8  | P1 to P4 investigation                                                                                                           | Security Lead as incident lead | Evidence per item                                                                                         |
| H9  | D-I05 to D-I09                                                                                                                   | Owner                          | Unchanged; pending; not blocking WP-I17                                                                   |

**D. Evidence still missing**

| Evidence                                                                                                                | Why it matters                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Named reviewers, independence and conflict-of-interest declarations                                                     | Review independence cannot be shown without them                                                                                                                     |
| The Security Lead's own reproduction of the vulnerability                                                               | The current evidence is a code trace and parser output, not a recorded browser run                                                                                   |
| P1: deployed production code versus the repository version                                                              | Exposure unknown                                                                                                                                                     |
| P2: use of the write path (note: the rule-based path may leave no assistant log; missing logs are not proof of non-use) | Exposure unknown                                                                                                                                                     |
| P3: unintended transactions                                                                                             | Impact unknown                                                                                                                                                       |
| P4: need for reversal or correction and the existing reversal process                                                   | Business correction unknown                                                                                                                                          |
| Whether chat write tools are enabled in production today                                                                | Determines the urgency of the O5 blocking decision                                                                                                                   |
| A real-browser verification of the corrected behaviour                                                                  | No browser automation exists in the repository (the e2e specs are API-level) and none may be added without approval; a manual recorded run is the available evidence |
| Device and browser matrix (D-I08 pending)                                                                               | The manual run needs it                                                                                                                                              |

### 1.3 Review requirements (summary of `14`)

- **Architecture Owner:** confirm SECURITY-CRITICAL, scope against OA-01 to OA-08, that the waiver is WP-I17 only, that WP-T6c and WP-T3a stay, that WP-I17 precedes WP-I12, WP-I03 and WP-I16, that G19 to G22 are correctly defined, and that no security control is weakened.
- **Independent Security Lead:** the 13-item checklist (evidence and reproducibility, phrase bypass, negation and ambiguity, snapshot binding, stale-card and newer-proposal invalidation, closure, cancellation and expiry, single use and idempotency, authorization revalidation, amount visibility, outcome verification, regression tests including L22 and L23, P1 to P4, residual risks and gates). Must not be the requester, preparer or implementer.
- **Final owner approval:** only after both reviews are recorded.

## 2. Implementation readiness: WP-I17 exact scope

### 2.1 Source files expected to change

| File                                                     | Expected change                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/src/assistant.js`                              | Replace the global `pending` handling: `ask`, `confirmAsk`, `skills.confirm`, `skills.cancel`, `submit`, the spoken "Say yes or no" prompt and the automatic `listen()` after a spoken question in `say`; make the confirmation controls call the controller directly; cancel the proposal when the panel closes in `open(false)`; classify input while a proposal is pending |
| `apps/web/src/assistant-nlu.js`                          | `parseCommand`: stop returning a confirming intent that executes; keep the lexicon for reply-like classification; exact negative-list cancel                                                                                                                                                                                                                                  |
| `apps/web/src/assistant-tools.js`                        | `add_customer` and `record_payment`: build the proposal snapshot (for payments resolve the branch before the card and show it), pass one idempotency key per proposal                                                                                                                                                                                                         |
| `apps/web/src/assistant-confirm.js` (new, name proposed) | Pure confirmation controller implementing the state model of `16` section 1                                                                                                                                                                                                                                                                                                   |
| `apps/web/src/api.js`                                    | Expected unchanged: it already accepts a caller-supplied Idempotency-Key header (to be confirmed at kickoff)                                                                                                                                                                                                                                                                  |

Not changed: anything under `apps/api/`, `modules/`, `database/`, `package.json`, lockfile, workflows, configuration, the frozen baseline and its manifests.

### 2.2 Tests to add or update

| Test                                                                                            | Action                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/assistant-nlu.test.ts` (existing assertions for `yes` and `haan karo` as `confirm`) | Update to the approved rule (OA-04), with the owner's approval recorded; no other assertion weakened                                                                                                                                   |
| `tests/unit/assistant-confirm.test.ts`                                                          | New: transition table, exhaustive sequence test (L23), phrase classes (typed and simulated recognition), supersession, snapshot immutability, close, abort and expiry (L22), keyboard activation event, double activation              |
| `tests/unit/assistant-fitness.test.ts`                                                          | Extend with checks that only the controller runs a pending action and that no code sends the text "yes" through the text path or opens the microphone for a yes                                                                        |
| `apps/api/test/assistant-confirmation-api.test.ts`                                              | New integration test with the existing harness: permission removed between proposal and activation is refused and records nothing; the same idempotency key sent twice records one receipt; a changed argument is a different proposal |
| Real-browser run record                                                                         | Manual, on the approved device matrix, test tenant and non-production environment; recorded with browser and device (no automation dependency exists; adding one needs separate approval)                                              |

### 2.3 Existing behaviour that must be preserved

Routes, permissions, response shapes, the 30 per minute limit and the server tool review of the assistant API; API authorization on every write; the two-control card shape (Confirm and Cancel); cancelling with a plain "no" or "cancel"; reads, navigation, language and theme commands; the rule-based skills other than their confirmation step; reading values aloud (without the "say yes or no" invitation); the existing 607 unit tests and 1562 full-suite tests except the one replaced assertion; the frozen baseline.

### 2.4 Security invariants

| #   | Invariant                                                                                                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | Only activation of the current proposal's Confirm control starts execution (tap, click, keyboard Enter or Space)                                                |
| I2  | Typed or spoken natural-language input never confirms, including yes, haan, ok, theek hai, kar do and negation-bearing or ambiguous phrases                     |
| I3  | Only an exact entry of the approved negative list cancels; reply-like input leaves the proposal pending; unrelated input never confirms, cancels or replaces it |
| I4  | Each proposal has an opaque id and an immutable snapshot; what the card shows is what runs                                                                      |
| I5  | A new proposal supersedes the old one visibly before the new one is confirmable; an old control never confirms a newer proposal                                 |
| I6  | Panel closure, cancellation, turn abort, sign-out and expiry make the proposal terminal; a terminal proposal never runs                                         |
| I7  | One activation executes at most once; the control is disabled at once                                                                                           |
| I8  | One idempotency key per proposal, reused for the call                                                                                                           |
| I9  | Authorization is checked before the card, at activation, and by the API at execution with the person's token                                                    |
| I10 | Financial actions show amount, customer, mode and branch, with the amount read back; the control label names the action and amount                              |
| I11 | Success is reported only after the outcome is verified; an unverified result is reported as unconfirmed and not retried automatically                           |
| I12 | At most one proposal is PENDING at any time                                                                                                                     |

### 2.5 Dependencies and sequencing

WP-I17 has no new-package predecessor; WP-T6a and WP-F4 are waived for WP-I17 only; WP-T6c and WP-T3a are kept. It precedes WP-I12, WP-I03 and WP-I16. No new write tool, chat execution path (WP-T3b, WP-T13c), hands-free mode or wake phrase starts before it. It starts only after ACR-010 approval.

### 2.6 Server-side controls and the WP-T3b dependency

WP-I17 delivers none of these; they belong to WP-T3b (and VF-01, VF-02): server verification that a human confirmed, a single-use approval bound to tenant, actor, action, target, payload hash, version and expiry, server-side expiry and replay refusal, per-tool outcome audit. Until they exist, client-side confirmation is not sufficient for production writes (`16` section 2.3) and `record_payment`, `add_customer`, their rule-based equivalents and any new class C write stay blocked in production (G22). The blocking mechanism and the interim risk acceptance are owner decisions (H6). Restricted non-production execution only, on a test tenant with test data, idempotency and audit active.

### 2.7 Test environment and rollback

| Item               | Requirement                                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit tests         | Run without a database: `npm run test:unit`                                                                                                                                                                                       |
| Integration tests  | Only on the disposable cluster by the existing procedure (`npm run db:test:up`, then the environment variables it prints, then `npm test`, then `npm run db:test:down`); never the development database                           |
| Manual browser run | Non-production environment, test tenant, test data, approved device matrix; the engineer records device, browser, steps and result                                                                                                |
| Quality commands   | `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:unit`, `npm test`, then the pull request CI checks (including the Standards check, whose rule STD-008 forbids AI attribution lines in commit messages) |
| Rollback           | Revert the single WP-I17 change set. A rollback reinstates the defect, so it needs the Security Lead's agreement and an interim control (the O5 blocking decision)                                                                |
| Change shape       | One reviewable pull request containing the controller, the wiring, the tests and the one updated assertion                                                                                                                        |

## 3. Milestone execution checklist (five stages only)

### A. ACR-010 approval

| Aspect              | Content                                                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Entry criteria      | The packet in section 1 is delivered; reviewers are named (H1)                                                                                                                                                                                               |
| Required evidence   | Review A (classification, declarations, evidence reference, date, decision); Review B (checklist B1 to B13 results, findings, required remediation, decision, declarations, date); Review C (final owner approval); O1, O4, O5 decisions (H5 to H7) recorded |
| Exit criteria       | All three reviews recorded by the actual humans with approval; any required remediation of ACR-010 text done; G20 evidence exists in `14`                                                                                                                    |
| Blocking conditions | A reviewer is the requester, preparer or implementer; a review is missing or rejected; independence or conflict-of-interest declarations missing                                                                                                             |
| Status now          | **COMPLETE** (approvals recorded 2026-11-19; limitations in `14`)                                                                                                                                                                                            |

### B. WP-I17 implementation

| Aspect              | Content                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Entry criteria      | Stage A exit; the owner's instruction to begin; test environment ready (section 2.7)                                                                               |
| Required evidence   | The change set limited to the files in 2.1; new and updated tests in 2.2; the owner-approved text of the replaced assertion; the confirmation design approved (H7) |
| Exit criteria       | Typecheck, lint, format, unit and full suites pass with no failure or skip; no file outside 2.1 and 2.2 changed; no dependency, schema, workflow or config change  |
| Blocking conditions | Any invariant of 2.4 not met; a change outside the approved scope; a test weakened rather than replaced as approved                                                |
| Status now          | **COMPLETE on automated evidence** (working tree only; see section 6)                                                                                              |

### C. Security regression

| Aspect              | Content                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry criteria      | Stage B exit                                                                                                                                                                                                                                                                                                                                                                                 |
| Required evidence   | L21 phrase suite, L22 invalidation suite, L23 table and exhaustive sequence tests all pass; integration test on the disposable cluster; fitness checks; manual real-browser run on the device matrix for every case in `13` section 7 (typed yes, spoken yes, "nahi karo", tap, keyboard, double activation, close then reopen) with record of device and browser; existing suites unchanged |
| Exit criteria       | Every item passes with recorded evidence; the independent Security Lead confirms the regression result                                                                                                                                                                                                                                                                                       |
| Blocking conditions | Any failure; any case not run; a second confirmation path found; an unrecorded manual run                                                                                                                                                                                                                                                                                                    |
| Status now          | **PARTIAL**: automated suites and a 30-check real-browser run done; real-microphone device run, other browsers and the Security Lead confirmation not done                                                                                                                                                                                                                                   |

### D. Gates G19, G20, G21 and G22

| Gate                   | Required evidence                                                                                                                                                  | Exit criterion                                                     | Status now                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| G19 (release-blocking) | Stage C evidence: no natural-language input executes a pending action; only the control, once, bound to the snapshot; closure, cancellation and expiry invalidate  | All stage C items pass                                             | **OPEN, not passed**                                                       |
| G20                    | Review A, B and C approvals recorded in `14` with independence declarations                                                                                        | Approval evidence exists before any WP-I17 source change is merged | **PASSED on recorded evidence, with the recorded independence limitation** |
| G21                    | P1 to P4 each investigated with evidence (exposure found, no exposure found with the evidence, or not determinable) and any correction of business records decided | All four recorded; note that missing logs are not proof of non-use | **OPEN**                                                                   |
| G22 (release-blocking) | Server-side approval enforcement (WP-T3b) tested, or the owner's recorded risk acceptance and production blocking decision                                         | One of the two recorded                                            | **OPEN, not passed**                                                       |

### E. Final acceptance decision

| Aspect              | Content                                                                                                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry criteria      | Stages A to D complete                                                                                                                                                            |
| Required evidence   | The evidence of A to D collected in `14`, `15` and the implementation pull request; the independent Security Lead's regression confirmation; the owner's record                   |
| Exit criteria       | The owner records acceptance or rejection; accepted only if G19 to G22 are satisfied with evidence; the change record log entry for ACR-010 is added at that point and not before |
| Blocking conditions | Any open gate; any unresolved Security Lead finding; any unrecorded evidence                                                                                                      |
| Status now          | **NOT REACHED**                                                                                                                                                                   |

## 4. Remaining blockers (actual)

1. Reviewers not named (H1); Review A, Review B and Review C not done.
2. O1, O4 and O5 decisions not made (H5 to H7); G22 open.
3. P1 to P4 not investigated; production exposure unknown.
4. No real-browser verification path other than a manual run; the device matrix is not defined (D-I08).
5. Server-side approval (WP-T3b) does not exist; production chat writes remain unprotected server-side until it does or the owner decides otherwise.
6. D-I05 to D-I09 pending (not blocking WP-I17).

## 5. One exact next action

**The owner names the Architecture Owner and the independent Security Lead (H1): two different people who did not request, prepare or implement ACR-010 or WP-I17.** The next substantive step after that is their actual reviews in `14`, then the owner's final approval, and only then the authorised WP-I17 implementation.

Final status: **ACR-010 APPROVED — WP-I17 IMPLEMENTATION AUTHORISED (gates G19, G21 and G22 open; limitations recorded in `14`)**

## 6. Implementation record

Written from actual results on 2026-11-19 (not committed, not pushed).

| Item                            | Result                                                                                                                                                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source changed                  | `apps/web/src/assistant.js`, `assistant-nlu.js`, `assistant-tools.js`; new `apps/web/src/assistant-confirm.js`. `api.js`, `apps/api/`, schema, dependencies, workflows, configuration: unchanged                                                                                                   |
| Tests                           | New `tests/unit/assistant-confirm.test.ts` (11, including the exhaustive sequence test); new `apps/api/test/assistant-confirmation-api.test.ts` (4); extended `tests/unit/assistant-fitness.test.ts` (2 new checks); one existing assertion replaced in `tests/unit/assistant-nlu.test.ts` (OA-04) |
| Mutation checks                 | Three deliberate defects in the controller were caught by the new tests (5, 2 and 1 failures); a stray `submit('yes')` was caught by the fitness test; all restored                                                                                                                                |
| Quality commands                | `typecheck` 0 errors; `lint` 0 problems; `format:check` clean; `test:unit` 620 of 620; full `npm test` on a disposable cluster 1579 of 1579, 0 failed, 0 skipped (was 1562 before WP-I17)                                                                                                          |
| Not yet done                    | Manual real-browser run on a device (stage C); the independent regression confirmation; G19, G21, G22 evidence; CI on a pull request                                                                                                                                                               |
| Implementation note             | While a model turn is suspended on a pending card, an unrelated message is queued and answered after the card is resolved (the proposal stays pending); this differs slightly from `16` section 1, which assumed an immediate answer                                                               |
| Not implemented in this package | Amount in words on the payment card (WP-I06); server-side approval (WP-T3b); the production write-blocking mechanism (open owner decision); session expiry wiring (WP-I07, the controller provides `expire()`)                                                                                     |

Stage B is complete on the automated evidence. Stage C (security regression) is NOT complete until the manual browser run is recorded. G19 stays OPEN.

### 6.1 Real-browser run (2026-11-19)

**What was run.** Headless Google Chrome, driven over the DevTools protocol with trusted input events (real key presses for Enter and Space, real text insertion), loaded the REAL assistant code (`assistant.js`, `assistant-confirm.js`, `assistant-nlu.js`, `assistant-tools.js` copied byte-for-byte from the working tree, verified identical) on a local test page. Only `api.js` was replaced by a recording stub, and the model was a scripted stub that asks for `record_payment` or `add_customer`. The harness lives outside the repository (not committed).

**What this is NOT.** It is not a run against a real test tenant or the real API (the stack needs identity services and the development database, which were not touched), not a run with a real microphone or speech recognition (the recognition object was a stub), not a run on other browsers, phones or with a screen reader.

| Result     | Count |
| ---------- | ----- |
| Checks run | 30    |
| Passed     | 30    |
| Failed     | 0     |

Cases covered (S1 to S13): the payment card shows the action, amount and branch before anything is sent; typed yes, haan karo, nahi karo, mat karo, ok cancel, theek hai and हाँ leave the card pending with a hint and send nothing; an unrelated message leaves the card pending and is queued with a notice; a trusted Enter on the focused Confirm button sends exactly one POST /receipts with an Idempotency-Key, branch b1 and amount 500, then Enter or Space again does nothing; closing the panel disables the card and the old control then sends nothing; the exact word "cancel" cancels and a later "yes" sends nothing; a card of an earlier proposal cannot confirm a newer one and each proposal has its own key; three rapid clicks send one POST; add customer needs the control and sends one POST with a key; nothing on the page invites a spoken yes; a rule-based card survives the read-aloud switch and the microphone tap; interrupting the model turn that owns a card disables it and nothing executes.

Run log:

```
PASS S1 payment card appears with Confirm and Cancel, labelled with the action and amount  [{"t":"Record ₹500","d":false},{"t":"Cancel","d":false}]
PASS S1 the branch is shown on the card before confirming  Record ₹500 CASH from Ramesh Patil?CustomerRamesh Patil (9000000001)Amount₹500ModeCASHBranchMain BranchRecord ₹
PASS S1 nothing was sent yet
PASS S2 typed yes / haan karo / nahi karo / mat karo / ok cancel / theek hai / हाँ do not execute and the card stays pending  writes=0
PASS S2 a hint tells the person to use the Confirm button
PASS S3 an unrelated message does not execute, cancel or replace the pending card
PASS S3 the person is told the request is waiting
PASS S4 Enter on the focused Confirm button sends exactly one POST /receipts  ["/receipts"]
PASS S4 the call carries branchId b1, amount 500 and an Idempotency-Key header  {"Idempotency-Key":"<key>"}
PASS S4 the card is disabled after use
PASS S4 pressing Enter or Space again does nothing
PASS S5 closing the panel disables the pending card and says nothing was changed  {"done":true,"buttons":[{"t":"Record ₹500","d":true},{"t":"Cancel","d":true}],"text":"Re
PASS S5 clicking the old Confirm after reopening sends nothing
PASS S6 the exact word cancel cancels the card and nothing is sent  {"done":true,"buttons":[{"t":"Record ₹500","d":true},{"t":"Cancel","d":true}],"text":"Record ₹500 CASH
PASS S6 a later yes sends nothing (it is an ordinary message once nothing is waiting)
PASS S7 two cards exist: the old one disabled, the new one enabled  [[true,true],[false,false]]
PASS S7 clicking the old Confirm does not run the newer proposal
PASS S7 the new card executes exactly once
PASS S7 each proposal has its own idempotency key
PASS S8 three rapid clicks send exactly one POST
PASS S9 add customer: words do not execute
PASS S9 add customer: the control executes once with an Idempotency-Key  {"Idempotency-Key":"<key>"}
PASS S10 nothing on the page invites a spoken yes
PASS S11 the rule-based payment card appears  [{"t":"Record ₹500","d":false},{"t":"Cancel","d":false}]
PASS S11 toggling read-aloud leaves the pending rule-based card enabled (unrelated control)  [{"t":"Record ₹500","d":false},{"t":"Cancel","d":false}]
PASS S11 the rule-based card still executes once through its control with a key  ["/receipts"]
PASS S12 tapping the microphone leaves a pending rule-based card enabled  [{"t":"Record ₹500","d":false},{"t":"Cancel","d":false}] rec=1
PASS S12 the microphone did start (the stub was used)
PASS S13 interrupting the turn disables the card and says nothing was changed  [{"t":"Record ₹500","d":true},{"t":"Cancel","d":true}]
PASS S13 the old Confirm then sends nothing
{"total":30,"passed":30,"failed":[]}
```

### 6.2 Local equivalents of the CI checks (CI itself has NOT run)

CI cannot run without a commit and a push, which have not been done. Local equivalents on the working tree: `typecheck` 0 errors; `lint` 0 problems; `format:check` clean; `test:unit` 620 of 620; full `npm test` 1579 of 1579 with 0 skipped (disposable database); the Standards script against `origin/main` passes; `docs:check` up to date; the dependency audit reports no high or critical advisory (it warns that one ignore entry, GHSA-fc5q-39xc-vjpf, matches nothing now; not changed here). The commit-message rule STD-008 is untested until commits exist.

### 6.3 Diff and security review

Reviewed: the source diff of `assistant.js`, `assistant-nlu.js`, `assistant-tools.js`, the new controller, and the test diffs.

| #   | Finding                                                                                                                                                                                                                                                                                                                      | Severity                  | Note                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| R1  | Idempotency: one key per proposal is created before the card and reused for the single call; the server test shows the same key records one customer and a different key a second one                                                                                                                                        | OK                        | The browser never reuses a key for changed arguments (a changed argument is a new proposal)                   |
| R2  | Stale proposal handling: a new proposal supersedes the old one first; the old control is disabled and does nothing (unit, exhaustive and browser tests)                                                                                                                                                                      | OK                        |                                                                                                               |
| R3  | Authorization: the browser checks its permission list before the card; the API enforces permission at execution with the person's token (integration test: roles without customer.create are refused and nothing is recorded). There is no second browser-side check at the moment of confirmation; the API is the authority | OK, by design             | Not server-side approval (WP-T3b)                                                                             |
| R4  | The controller state EXECUTED means "confirmed and started", not "the API call succeeded": for model tools the card's run only resolves the promise and the call is made by the tool afterwards; a failure is reported to the model in the tool result                                                                       | Low                       | State naming only; outcome verification belongs to WP-I12                                                     |
| R5  | If a call succeeds on the server but the response is lost, the model may propose again with a new key and the server cannot recognise the duplicate                                                                                                                                                                          | Low (existing limitation) | Needs outcome verification (WP-I12) and server-side approval (WP-T3b)                                         |
| R6  | While a model turn waits on a card, an unrelated message is queued and answered after the card is resolved                                                                                                                                                                                                                   | Low                       | Documented difference from `16`                                                                               |
| R7  | The browser behaviour is verified by a harness that is not in the repository; the repository's tests cover the controller, the classifier, source-text fitness checks and the API, but not the DOM wiring                                                                                                                    | Medium (test coverage)    | A repository-level browser test needs a tool the repository does not have; adding one needs separate approval |
| R8  | Real speech: the spoken path uses the same classifier on the recognised text and no longer opens the microphone for a yes, but it was not exercised with a real microphone                                                                                                                                                   | Medium (evidence gap)     | Manual device run needed                                                                                      |
| R9  | Session expiry: the controller has `expire()` but it is not wired to the 30-minute session limit (WP-I07)                                                                                                                                                                                                                    | Medium (known)            | Close, cancel, abort and supersede are wired and tested                                                       |
| R10 | Gaps to carry: amount in words (WP-I06), explicit-confirmation presentation beyond label, branch and amount (owner design), production blocking mechanism                                                                                                                                                                    | Info                      |                                                                                                               |

### 6.4 Gate evaluation on individual evidence (2026-11-19)

| Gate | Evidence                                                                                                                                                 | Status                                                                                                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G19  | Unit and exhaustive tests (L21 to L23), integration tests, fitness checks, the 30-check real-browser run for typed input and controls                    | **NOT PASSED.** Missing evidence: a run with a real microphone on a device, the expiry wiring (WP-I07), other browsers and devices, and the Security Lead's confirmation of the regression |
| G20  | Approvals recorded in `14`                                                                                                                               | **PASSED on recorded evidence**, with the recorded limitation (one person in all three roles)                                                                                              |
| G21  | P1 to P4 were not investigated (no production access or deployment records)                                                                              | **OPEN**                                                                                                                                                                                   |
| G22  | Server-side approval does not exist; the owner accepted the interim risk and approved the blocked-operations list; the blocking mechanism is not decided | **OPEN**                                                                                                                                                                                   |

### 6.5 Final acceptance decision

**NOT ACCEPTED YET.** The implementation is complete and well evidenced for typed input and the Confirm control, but G19, G21 and G22 are not met, so the final acceptance record cannot be made. No commit, push or CI run has happened.

### 6.6 Gate re-evaluation after the owner's blanket approval (2026-11-19, later session)

The owner stated that every approval needed is given ("jo bhi approval chahiye wo approval hai") and asked for the gates to be completed. An approval can settle a decision or accept a risk; it cannot create evidence that does not exist. What was done, and what each gate now stands on:

| Gate             | New evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Status                                                                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G19              | The 30-check browser harness also passed 30 of 30 in Microsoft Edge (a second browser, same Chromium engine, headless, stubbed backend and microphone). Still missing: a run with a real microphone on a device, Firefox, Safari and phone browsers, a screen reader, the expiry wiring (WP-I07, the controller's `expire()` is tested but not connected to the 30-minute limit), and a Security Lead confirmation separate from the owner                                                                                                                                                                                                                                                                                                                                               | **NOT PASSED**                                                                                                                                                                                                                                                                                                        |
| G20              | Unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **PASSED on recorded evidence** (one person in all three roles)                                                                                                                                                                                                                                                       |
| G21              | P1, partly: the only deployment workflow in the repository (`deploy.yml`) deploys to an EC2 _test_ server by manual dispatch; its last run was 2026-11-18 03:15 UTC (run 44229174219, commit b2439b6, success), which contains the pre-fix behaviour; the fix (main 6a37b1c and later) has not been deployed by any run. Whether any other production environment exists cannot be determined from the repository. P2, P3 and P4 need access to the deployed server's data (decision-log rows, customer and receipt records, the reversal process), which this work does not have                                                                                                                                                                                                        | **OPEN**                                                                                                                                                                                                                                                                                                              |
| G22              | Owner decision (2026-11-19): use the capability endpoint approach, and do NOT treat client-side confirmation plus API permission checks as sufficient security for production business writes. Built and tested: the server switch `ASSISTANT_ALLOW_CHAT_WRITES` (default OFF) removes business-write tools from model answers; `GET /assistant/capabilities` returns `{ chatWrites }`; the browser asks it before proposing any write (model tools and the typed rule commands add customer and receive payment) and fails closed; browser run 34 of 34 including the blocked and fail-closed cases. Not done: server-side approval itself (WP-T3b: a verified single-use approval, VF-01 and VF-02), so business writes through the assistant stay OFF in production until that exists | **Met on the gate's blocking limb once the guard is merged to main** (owner risk acceptance and blocking decision recorded, mechanism built and tested; not merged yet, so not passed today). It does NOT mean writes are approved: server-side approval (WP-T3b) is the only way to switch business writes on safely |
| Final acceptance |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | **NOT ACCEPTED**                                                                                                                                                                                                                                                                                                      |

Deployment note: the guard is off by default, so after it is deployed the model can no longer record payments or add customers until the setting is turned on.
