# 13 Confirmation Safety Discrepancy Assessment

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

## 1. Verdict in one paragraph

**The reported discrepancy is confirmed and it is worse than reported.** In the existing assistant a typed or spoken word executes a pending business write, and several phrases that contain a negation ("nahi karo", "mat karo", "ok cancel") are classified as a confirmation. The confirmation button does not execute anything itself: it sends the word "yes" through the same text path. A card from an earlier proposal can confirm a newer one, and closing the panel does not cancel a pending action. This contradicts owner decision 5 (a tap, never a spoken yes), FR-VOI-10 and the approved policy of this phase. It is a **release-blocking** safety gap (gate G19). The plan to correct it is WP-I17, delivered first. No code or test was changed by this assessment.

## 2. Policy preserved

All business writes need confirmation; financial, approval and irreversible actions need explicit confirmation; only deliberate activation of the confirmation control (tap, click or keyboard activation) confirms; typed or spoken yes, haan, ok or similar never executes a pending action; ambiguous replies leave the action pending; drafts never execute a business transaction. D-I01 to D-I04 are unchanged.

## 3. Evidence: how the code works today

Method: the source was read and traced; the existing pure parser `parseCommand` was executed on sample phrases (a read-only call). The full flow was not run in a browser, so the end-to-end path is established by code reading, not by a recorded browser session.

| #   | Step                                         | Where (file and function)                                                                                                                                                                                                                                                                                              | What it does                                                                                                                                       |
| --- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | A write tool or rule asks for a confirmation | `apps/web/src/assistant-tools.js`: `add_customer`, `record_payment` call `confirm(...)`; `apps/web/src/assistant.js`: `confirmAsk`, `ask`, and the rule skills `add_customer`, `receive_payment`, `logout`                                                                                                             | `ask` stores one global `pending = { run, no }` and shows a card with two buttons                                                                  |
| E2  | The confirmation button                      | `assistant.js`, `ask`: `yes` button `onClick: () => submit('yes')`; `No` button `submit('no')`                                                                                                                                                                                                                         | The button does not call the action; it sends the text "yes" through `submit`                                                                      |
| E3  | The text path                                | `assistant.js`, `submit`: if `pending` exists, `parseCommand(q).intent` is `confirm` or `cancel`, then `skills.confirm()` or `skills.cancel()`; any other text drops the question (counts as No) and is handled as a new request                                                                                       | Typed text and recognised speech both enter here                                                                                                   |
| E4  | The classifier                               | `apps/web/src/assistant-nlu.js`, `parseCommand`: if the text has at most four words and contains any of yes, yeah, yep, confirm, ok, okay, proceed, haan, han, ha, haa, kar, karo, theek, thik, and Devanagari equivalents, the intent is `confirm`. This check comes before the check for no, nahi, cancel, stop, mat | Any short phrase containing karo or ok confirms, even with a negation                                                                              |
| E5  | Execution                                    | `assistant.js`, `skills.confirm`: sets `pending = null` and runs `await p.run()`; the run resolves the tool promise or performs the API call                                                                                                                                                                           | A single slot, used once per proposal                                                                                                              |
| E6  | Spoken confirmation                          | `assistant.js`, `ask`: `say(text + " Say yes or no.")`; `say`: `u.onend` calls `listen()` when `pending && viaVoice`; `listen` sets the recognition language and on a final result calls `submit(finalText)`                                                                                                           | After a question is read aloud the microphone opens by itself, and a spoken yes goes to E3                                                         |
| E7  | Authorization                                | `assistant-tools.js`: `ctx.perms.includes('customer.create')` or `'receipt.create'` before the card; then `api('POST', ...)` with the person's token (`apps/web/src/api.js`)                                                                                                                                           | The browser checks the permission list held since sign-in; the API enforces permission at execution on every call (existing foundation role tests) |
| E8  | Idempotency                                  | `api.js`: every non-GET call adds `Idempotency-Key`, a new random value unless the caller passes one; the assistant does not pass one                                                                                                                                                                                  | Not tied to the confirmation                                                                                                                       |
| E9  | Closing the panel                            | `assistant.js`, `open(false)`: stops the microphone and speech; does not touch `pending`                                                                                                                                                                                                                               | A pending action survives a closed panel                                                                                                           |
| E10 | Tests                                        | `tests/unit/assistant-nlu.test.ts` lines 62 to 67 assert `parseCommand('yes')` and `parseCommand('haan karo')` are `confirm`                                                                                                                                                                                           | The existing test encodes the behaviour that conflicts with the policy                                                                             |

## 4. Reproduction of the classifier (existing function, executed read-only)

| Phrase                                           | Classified as | Meaning of the phrase | Result                                |
| ------------------------------------------------ | ------------- | --------------------- | ------------------------------------- |
| yes, haan, ok, ha, theek hai, kar do, haan karo  | confirm       | yes                   | executes the pending action           |
| nahi karo                                        | confirm       | do not do it          | **executes**                          |
| mat karo                                         | confirm       | do not do it          | **executes**                          |
| karo mat                                         | confirm       | do not do it          | **executes**                          |
| cancel karo                                      | confirm       | cancel it             | **executes**                          |
| ok cancel                                        | confirm       | ambiguous             | **executes**                          |
| yes no, no yes, stop ok                          | confirm       | ambiguous             | **executes**                          |
| the Devanagari forms of "no, do it" (nahin karo) | confirm       | do not do it          | **executes**                          |
| sure, go ahead, do it                            | unknown       | yes                   | does not execute (drops the question) |

These classifications are the actual output of `parseCommand`; whether the pending action then runs follows from E3 and E5.

## 5. Answers to the required analysis

1. **Files and functions:** listed in section 3.
2. **Typed confirmation today:** typing yes, haan, ok and similar into the box, or clicking the button, reaches `submit`, then `parseCommand`, then `skills.confirm`, then the action runs.
3. **Spoken confirmation today:** after a spoken question the microphone opens by itself; the recognised words reach the same path.
4. **Can either path execute a pending business write?** Yes, both. The affected writes are add customer and record payment (and the rule-based versions of them); sign out also uses the same card.
5. **Authorization before execution:** the browser checks its stored permission list before the card is shown, not again when the person confirms. The API checks the permission on every call with the person's token, so an unauthorised write is refused by the API; this part is sound.
6. **Binding to exact arguments:** partly. The card and the API call use the same variables inside one function. Gaps: the card of a payment started by the model does not show the branch, which is chosen after confirmation (the first active branch); the buttons of an older card call `submit('yes')`, which confirms whatever is pending now, so a card is not bound to its own action; there is no identifier or hash.
7. **Cancellation, expiry, replay:** closing the panel does not cancel; any other message cancels the question; there is no expiry (the session model is not wired); the single slot is cleared before the run, so a second yes finds nothing waiting, but the idempotency key is new for each call, so the server would not recognise a repeated submission.
8. **Existing tests:** one test asserts that yes and haan karo are confirm. Nothing tests the pending state, the button, the spoken flow, closing the panel, negation, ambiguity or double activation. The evaluation set checks the model's tool requests, not the browser confirmation.
9. **Impact:** see section 6.
10. **Dependencies:** see section 8.

## 6. Security and business impact

| Aspect               | Assessment                                                                                                                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Severity             | High to critical: a negated or misheard utterance can create a financial record or a customer                                                                                                        |
| Likelihood           | Real: Hinglish speakers say "nahi karo" and "mat karo"; recognition errors and background speech are normal; the microphone opens automatically after the question                                   |
| Business             | A wrong receipt is applied to the oldest dues of a customer and is a ledger entry; correcting it needs a reversal process that was not examined here. A wrong customer record is a master-data error |
| Control weakness     | The approved rule (tap only) is not enforced; decision 5 and FR-VOI-10 (listed as new) are unmet                                                                                                     |
| Existing mitigations | The API checks permission and the person sees a card with values first; typed or spoken text other than the listed words cancels the question                                                        |
| Scope                | The existing assistant on the main branch; not caused by the Prompt 09 foundation                                                                                                                    |
| Not affected         | Server tenant isolation, permission enforcement, decision log                                                                                                                                        |

## 7. Required test cases and acceptance criteria

**Phrase list (unit, typed and as simulated recognition results):**

- Must leave the action pending and must not execute: yes, haan, ok, okay, theek hai, kar do, haan karo, proceed, ha, sure, go ahead, do it, and the Devanagari forms of yes.
- Must never execute (negation-bearing or ambiguous), pending stays and a hint is shown: nahi karo, mat karo, karo mat, cancel karo, ok cancel, yes no, no yes, stop ok, okay but wait, and the Devanagari forms of "no, do it".
- Simple negatives (no, nahi, cancel, ruko, and their Devanagari forms) cancel the action.

**Behaviour tests:**

1. Activation of the control by tap, click, and by keyboard (Tab to the control, press Enter or Space) executes once.
2. A second activation does nothing; a stale card (replaced by a newer proposal, cancelled, closed) is disabled and does nothing.
3. A new proposal supersedes the earlier one; the earlier card cannot confirm the newer one.
4. Any change of an argument creates a new proposal; the earlier confirmation cannot execute it.
5. Closing the panel cancels the pending action; reopening and activating an old card does nothing.
6. The spoken question no longer says "say yes or no" and the microphone does not open automatically for it.
7. The payment card shows the branch that will be used and the amount read back (explicit confirmation).
8. Integration against the real API: permission removed between proposal and activation is refused by the API and records nothing; one idempotency key per proposal records one receipt when sent twice.
9. A fitness check that only the confirmation controller can run a pending action.
10. Draft, read and navigation tools cannot execute a write.

**Acceptance criteria:** as listed for WP-I17 in `03`. The existing assertion in `assistant-nlu.test.ts` that `haan karo` is a confirm conflicts with the policy and is replaced by the new rule through WP-I17, with the owner's approval recorded; no test is weakened, it is changed to the approved behaviour.

## 8. Corrective plan and dependency impact

**WP-I17 Tap-only confirmation remediation** (added by this assessment; wave 1, first; full contract in `03`). It is the corrective slice of the existing catalogue package WP-T6c, whose scope is voice read-back and tap-only confirmation. Read-back stays in WP-I06.

| Package              | Impact                                                                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-T6c (existing)    | Its tap-only portion is delivered by WP-I17. Its catalogue predecessors are WP-T6a (measurement harness) and WP-F4 (session model); neither is needed to fix this gap. Starting WP-I17 first needs the owner's sequencing approval |
| WP-I12               | Now depends on WP-I17; builds the control table and the execute path on top of the corrected confirmation                                                                                                                          |
| WP-I03               | Now depends on WP-I17; the voice lifecycle no longer includes listening for a yes                                                                                                                                                  |
| WP-I06               | Read-back feeds the explicit card; unchanged otherwise                                                                                                                                                                             |
| WP-I07               | Session expiry later cancels pending actions (30 minutes, D-I03); until wired, close cancels                                                                                                                                       |
| WP-I16               | Depends on WP-I17; gate G19                                                                                                                                                                                                        |
| WP-T3b, WP-T13a to c | No new write tool or chat execution path starts before WP-I17 is done                                                                                                                                                              |

The dependency graph stays acyclic: WP-I17 has no new-package predecessors.

## 9. Governance

| Question                                        | Answer                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is a frozen contract changed?                   | No. No API, event, data contract or schema changes; the existing Idempotency-Key header is reused. AST-BL-001 v1.1.0 is untouched                                                                                                                                                                                                                                                           |
| Is a formal change request needed?              | **Yes: ACR-010, class SECURITY-CRITICAL CHANGE, prepared in `14`. Status: PREPARED, NOT APPROVED.** Independent Security Lead review and approval are required, the requester cannot approve, and the product owner's approval of the corrective direction does not approve it. Not entered in the governance change log until approved                                                     |
| Owner decisions on this assessment (Prompt 11F) | OA-01 to OA-08 recorded in `09`: WP-I17 authorised as highest priority; the defect is a security incident for triage, not a confirmed breach; WP-T6a and WP-F4 waived for WP-I17 only; the `haan karo` test expectation to be replaced; unambiguous negatives may cancel and never confirm; ambiguity stays pending; only the control confirms; closure, cancellation and expiry invalidate |
| Other pending decisions                         | D-I05 to D-I09 remain pending and are not resolved here                                                                                                                                                                                                                                                                                                                                     |

### Earlier draft of ACR-010 (superseded by the prepared request in `14`; NOT APPROVED)

Requester: Assistant Platform Lead. Justification: the existing assistant violates the approved tap-only confirmation policy. Requirements: FR-VOI-10, FR-VOI-04, FR-ACT-04, FR-ACT-06 to FR-ACT-08. Modules: M15 browser assistant. Contracts: none. Security impact: approval boundary. Data impact: none. Compatibility: users can no longer confirm by words. Testing: section 7. Risk: high without the change, low with it. Approval: owner with Security Lead review. Rollback: revert the browser change. Verification: acceptance criteria of WP-I17.

## 10. Release-blocking assessment

| Item                                                                          | Assessment                                                                                                                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Blocks any voice release                                                      | Yes (gate G19 and G2)                                                                                                                                        |
| Blocks new write tools, chat execution (WP-T3b), hands-free mode, wake phrase | Yes, none starts before WP-I17                                                                                                                               |
| Blocks existing production use                                                | This is existing behaviour; the owner decides whether to treat it as an incident and how quickly WP-I17 is authorised. Until then the exposure continues     |
| Interim mitigation without code                                               | None proposed here; none of the existing controls prevents the negated-phrase case. Interim controls, if any, are the Security Lead's decision during triage |
| Implementation gate                                                           | Source remediation starts only after ACR-010 has independent Security Lead approval (G20)                                                                    |

## 11. Limits of this assessment

The path was established by reading the code and running the existing parser, not by driving a browser. Whether the deployed application matches the repository was not checked. The reversal process for a wrong receipt, and the number of times the assistant's write path has been used, were not examined.

## 12. Owner decisions recorded (Prompt 11F)

See `09`, section "Owner authorisations of Prompt 11F" (OA-01 to OA-08), and `14` for the change request. The authorisation of the corrective direction does not approve ACR-010.

## 13. Production exposure: outstanding checks

The defect is handled as a security incident for investigation and triage. It is not a confirmed production breach, and no exposure or non-exposure is claimed. Four checks are open and have owners and evidence sources in `14`: P1 whether deployed production code matches the vulnerable repository behaviour; P2 whether the affected write path has been used; P3 whether any unintended transaction occurred; P4 whether a reversal or correction is needed for affected business records. Gate G21 closes them with evidence.
