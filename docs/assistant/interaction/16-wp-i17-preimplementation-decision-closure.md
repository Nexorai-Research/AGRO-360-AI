# 16 WP-I17 Pre-Implementation Decision Closure

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

## Final status

**ACR-010 APPROVED — WP-I17 IMPLEMENTATION AUTHORISED (gates G19, G21 and G22 open; limitations recorded in `14`)**

This document proposed resolutions for the open points O1 to O5 of ACR-010. **On 2026-11-19 the owner recorded approval of everything needed ("sara approved hai jo chahiye"), acting as Architecture Owner, independent Security Lead and final owner, with both independence declarations confirmed** (`14`). ACR-010 is APPROVED with the limitations recorded in `14`. Decisions OA-01 to OA-08 and D-I01 to D-I04 are preserved; D-I05 to D-I09 remain pending; the WP-T6a and WP-F4 waiver applies to WP-I17 only.

| Open point | Subject                                           | Proposed resolution in this document                  | Status                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1         | Unrelated input while a confirmation is pending   | Deterministic state-transition model (section 1)      | ACCEPTED by the owner 2026-11-19. Implementation note: while a model turn is suspended on a pending card, an unrelated message is queued and answered after the card is resolved, because the turn cannot run concurrently; the proposal stays pending meanwhile |
| O2         | Reviewer role assignment                          | Separate roles and explicit record fields (section 3) | Roles recorded in `14`; one person acts in all three (the owner's choice)                                                                                                                                                                                        |
| O3         | Independence                                      | Independence rule and evidence (section 4)            | Declarations CONFIRMED by the owner 2026-11-19; independence rests on that declaration                                                                                                                                                                           |
| O4         | Confirmation presentation                         | Design requirements only (section 5)                  | Requirements ACCEPTED by the owner 2026-11-19; exact visual design is checked in the implementation review                                                                                                                                                       |
| O5         | Residual risk until server-side approval (WP-T3b) | Analysis and blocked-operations list (section 2)      | Interim risk ACCEPTED and blocked-operations list APPROVED by the owner 2026-11-19; the blocking MECHANISM is not decided (open)                                                                                                                                 |

## 1. O1: unrelated input while a confirmation is pending

### 1.1 Safety principles (all preserved)

1. Ambiguous input never confirms. 2. Unrelated input never confirms. 3. Explicit negative intent may cancel and never executes. 4. An unrelated question never silently executes or replaces a pending proposal. 5. Every proposal has an immutable identity and snapshot. 6. A new proposal invalidates the old one before it becomes confirmable. 7. An old confirmation control never confirms a newer proposal. 8. Only the deliberate confirmation control authorises confirmation. 9. Cancellation, expiry and panel closure invalidate the proposal.

### 1.2 Model

**Proposal.** Created when a write tool or rule asks for confirmation. It carries an opaque unique `id`, an immutable `snapshot` (action, target, every argument that will be sent, and for payments the branch), the person and tenant of the token, the turn it belongs to, and a creation time. The snapshot is what the card shows and what runs; it is never edited, only replaced by a new proposal.

**One active proposal at a time.** At most one proposal is in state PENDING. This matches the existing single slot and keeps every rule below simple.

**States:** PENDING (card shown, control enabled), EXECUTING (control used, call in flight), EXECUTED, FAILED, CANCELLED, SUPERSEDED, EXPIRED, INVALIDATED (panel closed, session ended, turn aborted, person changed). EXECUTED, FAILED, CANCELLED, SUPERSEDED, EXPIRED and INVALIDATED are terminal. A terminal proposal can never become PENDING or EXECUTING again.

**Input classes while a proposal is PENDING** (classification is by exact rules, not by a model):

| Class               | Definition                                                                                                                                                                                                                                                                                      | Effect                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K Control           | Activation (tap, click, or keyboard Enter or Space) of the Confirm control of this proposal's card                                                                                                                                                                                              | The only input that can start execution                                                                                                                                                                   |
| X Cancel control    | Activation of the Cancel control of this card                                                                                                                                                                                                                                                   | Cancels                                                                                                                                                                                                   |
| N Explicit negative | The whole normalised message equals an entry of the owner-approved negative list: no, nope, nahi, nahin, cancel, stop, ruko, and the Devanagari forms (for example नहीं, रुको, रद्द, नाही, नको; the final list per language is approved by the owner at kickoff). No other words may be present | Cancels                                                                                                                                                                                                   |
| A Reply-like        | Up to four words that contain any word of the existing affirmative or negative lexicon (yes, ok, haan, theek, kar, karo, no, nahi, mat, cancel, and so on) but are not an exact negative-list entry, including mixed phrases such as "ok cancel", "nahi karo", "mat karo"                       | Never confirms, never cancels; the proposal stays PENDING; a short hint is shown: "To confirm, use the Confirm button; to cancel, say cancel or use the Cancel button"; the text is not sent to the model |
| U Unrelated         | Anything else (a business question, a navigation request, a longer sentence, a number or name)                                                                                                                                                                                                  | Processed as a normal request; the proposal stays PENDING and unchanged; it is never confirmed, cancelled or replaced by this input                                                                       |
| P New proposal      | A write tool or rule asks for a new confirmation (from the model or the rule path)                                                                                                                                                                                                              | See transition table                                                                                                                                                                                      |
| T Turn abort        | The person interrupts the turn that created the proposal (barge-in, WP-I08)                                                                                                                                                                                                                     | The proposal of that turn is INVALIDATED                                                                                                                                                                  |
| C Close             | Panel closed, sign-out, change of person or franchise                                                                                                                                                                                                                                           | INVALIDATED                                                                                                                                                                                               |
| E Expiry            | The session idle limit passes (30 minutes, D-I03, connected when WP-I07 wires the session)                                                                                                                                                                                                      | EXPIRED                                                                                                                                                                                                   |
| O Old control       | Activation of a control of a card whose proposal is no longer PENDING                                                                                                                                                                                                                           | Ignored; the person is told the request is no longer waiting; nothing runs                                                                                                                                |

### 1.3 Transition table

| Current state  | Event                            | Next state                                         | Result                                                                                                                                                                                                                       |
| -------------- | -------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none           | P new proposal                   | PENDING (new id)                                   | Card shown                                                                                                                                                                                                                   |
| PENDING (id=p) | K control of p                   | EXECUTING                                          | Control disabled at once; authorization checked; the snapshot runs once with one idempotency key; the result is verified before success is reported                                                                          |
| PENDING (id=p) | X cancel control of p            | CANCELLED                                          | Nothing runs; the tool result to the model says "not done: the person cancelled"                                                                                                                                             |
| PENDING (id=p) | N explicit negative              | CANCELLED                                          | As above                                                                                                                                                                                                                     |
| PENDING (id=p) | A reply-like                     | PENDING (unchanged)                                | Hint only                                                                                                                                                                                                                    |
| PENDING (id=p) | U unrelated question             | PENDING (unchanged)                                | The question is answered; reads run automatically as today (D-I01); any write the model proposes in the answer is a P event                                                                                                  |
| PENDING (id=p) | U unrelated navigation           | PENDING (unchanged)                                | Navigation runs; screen hints expire (WP-F4 rule) but the proposal does not depend on the screen and stays                                                                                                                   |
| PENDING (id=p) | P new proposal q                 | p becomes SUPERSEDED first, then q becomes PENDING | The card of p is disabled and marked "replaced"; the person is told which request was replaced; the tool result for p to the model says "not done: replaced by a newer request"; q is confirmable only after p is SUPERSEDED |
| PENDING (id=p) | O old control of an earlier card | PENDING (unchanged)                                | Ignored with a notice                                                                                                                                                                                                        |
| PENDING (id=p) | T turn abort, C close            | INVALIDATED                                        | Nothing runs                                                                                                                                                                                                                 |
| PENDING (id=p) | E expiry                         | EXPIRED                                            | Nothing runs                                                                                                                                                                                                                 |
| EXECUTING      | any input                        | EXECUTING                                          | A second activation is ignored; cancel cannot stop a call already sent and the person is told it is in progress                                                                                                              |
| EXECUTING      | result                           | EXECUTED or FAILED                                 | Outcome verified before success is reported; no automatic retry                                                                                                                                                              |
| terminal       | K, X, N, P of the same id        | unchanged                                          | Ignored                                                                                                                                                                                                                      |
| terminal       | O old control                    | unchanged                                          | Ignored with a notice                                                                                                                                                                                                        |

### 1.4 The required cases

| Case                                                               | Behaviour                                                                                        | Principle |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | --------- |
| Unrelated business question                                        | Answered; proposal stays PENDING and visible; nothing executes or is replaced                    | 2, 4      |
| Unrelated navigation request                                       | Navigation runs; proposal stays PENDING; hints expire; no execution                              | 2, 4      |
| Ambiguous response (yes, ok, haan, ok cancel, nahi karo, mat karo) | Stays PENDING; hint only; not sent to the model                                                  | 1, 8      |
| Explicit negative (cancel, no, nahi)                               | CANCELLED; never executes                                                                        | 3         |
| New action proposal while another is pending                       | The old proposal is SUPERSEDED and visibly marked before the new card exists; the person is told | 4, 5, 6   |
| Confirming an old proposal after a newer exists                    | Ignored with a notice; the newer proposal is unaffected                                          | 7         |
| Panel closed, cancel, expiry                                       | Proposal terminal; nothing executes; later activation ignored                                    | 9         |

### 1.5 Edge cases

- Double activation or double click: the first moves to EXECUTING, the second is ignored.
- Activation after the panel was closed, after a reload or after sign-out: no PENDING proposal exists, so nothing runs.
- Two proposals in one model turn: the second supersedes the first and the person is told; both are listed in the turn's results; neither runs without activation of the control of the current one.
- The same action proposed twice with identical arguments: the second is a new proposal with a new id and supersedes the first.
- Argument changed (for example a different amount): a new proposal; the old control cannot confirm it.
- A message with more than four words containing "yes": class U, processed as a request; it cannot confirm.
- Voice: a recognised spoken phrase is classified exactly like typed text; the spoken prompt never invites a yes; the microphone does not open for a yes (WP-I17 scope).
- Authorization lost before activation: the activation is refused by the browser check and by the API; nothing is recorded.
- A reminder: a PENDING proposal stays identifiable (a persistent marker with its summary and controls) so it cannot be buried by later conversation; presentation detail is an O4 matter.

### 1.6 Rationale and alternatives considered

The model keeps one deterministic rule for every input: only the current proposal's control can start execution; all words are either cancel (exact list) or non-confirming. Superseding a pending proposal when a new one arrives follows the mandated principle 6 and is made visible so it is not silent (principle 4). Alternatives rejected: (a) cancelling the pending proposal on any unrelated input (the current behaviour) would be safe but would silently drop a request the person still wants and conflicts with OA-06; (b) allowing several pending proposals multiplies stale-card risk; (c) refusing new proposals while one is pending would stall a model turn with no way to continue. A residual risk accepted by this design: a PENDING card can remain open while the conversation continues; it is mitigated by the persistent marker, the 30-minute expiry (D-I03), closure invalidation and the single-slot rule.

### 1.7 Tests (added to the strategy as L23, and to the WP-I17 acceptance list)

1. Table-driven unit test: every state and event pair of 1.3 yields the stated next state and result.
2. **Exhaustive sequence test:** generate every sequence of up to five events over the alphabet {K for the current control, O for an old control, X, N, A, U, P, T, C, E} and assert the invariant that EXECUTING is reachable only by a K on the current PENDING proposal, that no terminal proposal ever changes, and that at most one proposal is ever PENDING. This needs no new dependency.
3. Phrase tests for classes N, A and U including Hinglish and Devanagari and the negation-bearing phrases of `13`.
4. Supersession test: a new proposal marks the old terminal before the new one is confirmable, and the old control does nothing.
5. Close, abort and expiry tests (L22).
6. Voice test: a recognised phrase goes through the same classifier; no spoken prompt invites a yes.
7. Integration: the old confirmation never produces an API call.

### 1.7a Reviewer acceptance needed

The Architecture Owner and Security Lead accept or change: the exact negative list per language, treating class A as non-processed, the rule that unrelated input leaves the proposal PENDING, and the supersession notice. Status: **PROPOSED, pending reviewer acceptance.**

## 2. O5: residual risk until server-side approval (WP-T3b)

### 2.1 Protection that exists before WP-T3b

| Protection                                                                                                                                                       | Source                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Authentication, tenant and user taken from the verified token only                                                                                               | foundation tests (Prompt 09)                                            |
| Permission checked by the API on every call with the person's own token (for example customer.create, receipt.create); role matrix verified for all system roles | `apps/api` endpoint guards; foundation role matrix test                 |
| Row-level security isolating franchises                                                                                                                          | database policy                                                         |
| Idempotency-Key required on mutations; the endpoint wrapper deduplicates repeated keys                                                                           | `api.js`, owner endpoint wrapper; route-level proof in the fitness test |
| Audit by the owning module for the write itself; one decision-log row per model turn (no text)                                                                   | owner module audit; decision log                                        |
| Per-person rate limit, quota and kill switch for the model path                                                                                                  | orchestrator, M15 controls                                              |
| Server-side review of model tool requests (unknown, malformed, role-denied are removed)                                                                          | `assistant-catalogue.ts`                                                |
| A confirmation card in the browser (to be corrected by WP-I17)                                                                                                   | browser only                                                            |

### 2.2 Protection unavailable until WP-T3b

- **No server-verified human confirmation.** The server cannot tell whether a person confirmed a model-requested write or a modified or defective client sent it. The token alone proves who the person is, not that they approved this action.
- No single-use approval bound server-side to tenant, actor, action, target and payload hash for chat writes (the approval token exists only for registry actions and needs a recommendation id, VF-02).
- No server-side expiry or replay protection of a confirmation; the idempotency key is generated by the client.
- No server-side per-tool outcome audit that links an executed write to an approval (C11 in `05`).
- The model-requested write path has no server-side check that a confirmation preceded it (VF-01 enforcement point is not built).

### 2.3 Is client-side confirmation alone sufficient for production execution?

**No, not under the approved requirements.** Owner decision 4 requires server-side approval for `record_payment`; VF-04 (approved) keeps `add_customer` as a class C action with approval; FR-ACT-05 requires server-side approval for every execute action. Client-side controls run on the person's device and can be bypassed or can be defective (the verified WP-I17 defect is itself an example). WP-I17 makes the client control correct; it does not make it a server-side security control.

### 2.4 Write operations to keep blocked in production until server-side approval exists

| Operation                                                                              | Why                                                                        | Status                            |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------- |
| Chat tool `record_payment` and its rule-based equivalent `receive_payment` (financial) | Owner decision 4 requires server approval                                  | Must remain blocked in production |
| Chat tool `add_customer` and its rule-based equivalent                                 | Class C with approval (VF-04)                                              | Must remain blocked in production |
| Any new class C chat write tool (WP-T13c, WP-T3b chat execution)                       | Same rule                                                                  | Not started                       |
| Approval actions and irreversible actions from chat                                    | Class C, explicit confirmation plus server approval                        | Not offered                       |
| Class B drafts (D-I01 approved)                                                        | A draft is not an executed business transaction; subject to the draft rule | Not blocked by this rule          |
| Reads, navigation, screen-only actions                                                 | Class A                                                                    | Not blocked                       |

How the blocking is done is **not decided**: the choices are a switch that removes the write tools and rule paths in production, or the existing coarse switch for the whole assistant; any mechanism that needs code is a separate work package and is not part of WP-I17. If the write tools are enabled in production today, that is part of the incident scope (P1 and P2 in `14`).

### 2.5 Restricted development or test-only execution

Permissible only if all hold: a non-production environment or a disposable test tenant with test data; the person's own token and role limits; WP-I17 behaviour in place (or the writes are done by an engineer under test control); idempotency keys and audit active; no real customer or ledger data; the environment is not reachable by production users. This is a proposal; the owner confirms it. It authorises no production write.

### 2.6 Required safeguards for any later production execution

Authorization re-checked at execution with the person's token and again server-side at the approval step; a single-use approval bound to tenant, actor, action, target, payload hash, version and expiry (existing token design, extended by VF-01 and VF-02); one server-validated idempotency key per approval; an audit record per executed write linking the approval, the person and the outcome; result verification before success is reported; replay and expiry refused server-side. These are WP-T3b, not WP-I17.

### 2.7 Risk acceptance

| Item                                                                                                                                                                 | Status                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner acceptance of the interim residual risk (client-only confirmation after WP-I17, writes blocked in production until WP-T3b, restricted non-production use only) | ACCEPTED by the owner 2026-11-19                                                                                                                                                                                                                                                               |
| Owner decision on how production write blocking is implemented                                                                                                       | **DECIDED 2026-11-19 under the owner's blanket approval, built and tested:** a server switch `ASSISTANT_ALLOW_CHAT_WRITES`, default OFF, removing business-write tools from model answers. It covers the model path only; the rule-based typed commands are not covered (see `17` section 6.6) |
| Approval of the blocked-operations list in 2.4                                                                                                                       | APPROVED by the owner 2026-11-19                                                                                                                                                                                                                                                               |

No production business write is authorised by this document.

## 3. O2: reviewer role assignment

The Architecture Owner and the independent Security Lead are separate human roles. Each review record in `14` carries these fields, all currently NOT RECORDED: reviewer name; organisation role; independence declaration; conflict-of-interest declaration; review date; approval or rejection; evidence reference. No name is invented, and the AI coordinator is not a reviewer. Both reviews remain PENDING until a real human records them. Naming the two people is a human decision (MD-01).

## 4. O3: independence

The person preparing ACR-010 cannot approve it. The independent Security Lead must not be the requester, the preparer or the WP-I17 implementer, and the Architecture Owner must not be the implementer either.

Evidence needed to demonstrate independence (all NOT RECORDED today): (1) a written independence declaration by each reviewer: they did not request, prepare, draft or implement ACR-010 or WP-I17; (2) a conflict-of-interest declaration, including any reporting or contractual relationship with the requester or implementer that could influence the review; (3) an owner record that assigns each person to the role; (4) a check of the repository history showing the reviewer has no authorship on the ACR-010 documents or the WP-I17 changes; (5) the reviewer's own evidence reference listing what was examined. The text of ACR-010 was prepared by the AI coordinator at the owner's request; a human reviewer must therefore review it independently rather than rely on the coordinator's cross-check.

## 5. O4: confirmation presentation (requirements only)

No framework, component library or implementation technology is chosen. The exact visual design remains subject to owner approval at kickoff.

| #   | Requirement                       | Ordinary confirmation (business writes, for example add customer)                              | Explicit confirmation (financial, approval, irreversible)                                                                                                                       |
| --- | --------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Action in plain words             | Required                                                                                       | Required, with the consequence stated (for example that a receipt is recorded and applied to the oldest dues first)                                                             |
| 2   | Values                            | Every argument that will be sent, read from the system, not model-written                      | Same, plus amount, currency, customer, mode, branch and reference, with the amount in numerals and in words in the person's language (read-back)                                |
| 3   | Controls                          | A Confirm control and a separate Cancel control                                                | Same                                                                                                                                                                            |
| 4   | Control label                     | Names the action                                                                               | Names the action and the amount; never a generic "Yes"                                                                                                                          |
| 5   | Initial focus                     | Keyboard focus is not required on Confirm                                                      | Keyboard focus is not placed on Confirm by default; reaching it takes a deliberate move                                                                                         |
| 6   | Keyboard and assistive technology | Operable by keyboard (Enter or Space); announced as a pending decision with the action summary | Same                                                                                                                                                                            |
| 7   | Distinction                       | Distinguishable by text, not by colour alone                                                   | Visibly and textually marked as high impact; for approval actions it names the approval and the approver rule; for irreversible actions it says so                              |
| 8   | Persistence                       | The pending proposal stays identifiable until resolved                                         | Same                                                                                                                                                                            |
| 9   | After use                         | Control disabled; result and verification shown                                                | Same                                                                                                                                                                            |
| 10  | Voice                             | Values may be read aloud; no spoken invitation to say yes                                      | Same                                                                                                                                                                            |
| 11  | Extra step                        | None                                                                                           | Optional second deliberate step: **OWNER CHOICE at kickoff** (single deliberate activation with the enhanced display is the minimum; a second step is allowed but not required) |

## 6. Traceability

| Item                           | Where it is reflected                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| OA-01 to OA-08                 | `09` authorisations; WP-I17 scope in `03`; mapping table in `14`                                             |
| D-I01 to D-I04                 | `09` resolved decisions; `11`                                                                                |
| WP-I17, WP-I12, WP-I03, WP-I16 | `03` and `04`: WP-I17 precedes the other three                                                               |
| G19, G20, G21, G22             | `10`; status in `15`: G19 open and release-blocking, G20 not passed, G21 open, G22 open and release-blocking |
| L21, L22, L23                  | `08`                                                                                                         |
| S22, S23                       | `07`                                                                                                         |
| R10 to R13                     | `09`                                                                                                         |
| ACR-010 review record          | `14` Review A, B, C; status in `15`                                                                          |
| O1 to O5                       | this document, `11`                                                                                          |
| WP-T6a and WP-F4 waiver        | WP-I17 only (`03`, `04`)                                                                                     |

## 7. Remaining human decisions

| #   | Decision or action                                                                                                          | Who                            |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| H1  | Name the Architecture Owner and the independent Security Lead (separate people, not the requester, preparer or implementer) | Owner                          |
| H2  | Complete Review A (classification)                                                                                          | Architecture Owner             |
| H3  | Complete Review B (checklist B1 to B13)                                                                                     | Independent Security Lead      |
| H4  | Final approval of ACR-010                                                                                                   | Owner, after H2 and H3         |
| H5  | Accept or change the O1 state model and the negative-phrase list                                                            | Reviewers and owner            |
| H6  | O5: accept the interim risk, decide how production writes are blocked, approve the blocked-operations list                  | Owner                          |
| H7  | O4: approve the visual design and decide single or two-step explicit confirmation at kickoff                                | Owner                          |
| H8  | Investigate P1 to P4                                                                                                        | Security Lead as incident lead |
| H9  | D-I05 to D-I09                                                                                                              | Owner (unchanged, pending)     |

## 8. Validation

Results are in `15`, section 7 (generated by script after this document was written).

## 9. Exact next action

H1 to H7 were recorded by the owner on 2026-11-19 (`14`). Next: WP-I17 implementation, then regression and the gate evidence (`17`). **ACR-010 APPROVED — WP-I17 IMPLEMENTATION AUTHORISED (gates G19, G21 and G22 open; limitations recorded in `14`).**
