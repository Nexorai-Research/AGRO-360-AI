# WP-T3b C5: Abort-state contract of assistant business writes

Recorded 2026-11-29 from the source code. Not an owner approval. Server behaviour marked "code" was read, not run against a database; that is C6.

Sources: `apps/api/src/ai-assistant-writes.controller.ts`, `modules/ai/src/{domain,application}/assistant-proposal*.ts`, migrations `0100`/`0101`, `apps/web/src/assistant-{write-flow,proposals,confirm}.js`, `assistant.js`.

## 1. Server states

```
PENDING  --approve--> APPROVED --execute ok--> EXECUTED
PENDING  --cancel---> REJECTED
APPROVED --cancel---> REJECTED
APPROVED --owner refuses / read-back differs--> FAILED
PENDING | APPROVED --newer proposal of the same person--> SUPERSEDED
PENDING | APPROVED --time passed (10 min)--> EXPIRED
```

`EXECUTED`, `FAILED`, `REJECTED`, `SUPERSEDED`, `EXPIRED` never change. A time-passed open proposal reads as `EXPIRED` even before anything writes it. `GET` takes no lock: while an execution is running it still answers `APPROVED`.

## 2. Rules for any client

1. Stopping, closing, aborting or a network error proves nothing about the server.
2. Before `approval` is sent, nothing can be written: the proposal cannot execute unapproved.
3. After `execute` may have been sent, only the server's state says what happened.
4. "Cancelled" after approval may be said only when `cancel` answered 200 `REJECTED`.
5. Never send `execute` again on your own, and never make a new proposal to recover an old one.
6. Browser timers are display only. Expiry is the server's.

## 3. Scenarios

| #   | Scenario                             | Server state          | Response                                                 | May the browser say "nothing happened"? | Outcome                    | GET needed   |
| --- | ------------------------------------ | --------------------- | -------------------------------------------------------- | --------------------------------------- | -------------------------- | ------------ |
| 1   | Cancel before proposal creation      | none                  | no request                                               | Yes                                     | known                      | No           |
| 2   | Cancel while creating                | `PENDING` (or none)   | 201, then `cancel` 200                                   | Yes: never approved                     | known                      | No           |
| 3   | Card closed                          | `PENDING`             | `cancel` 200                                             | Yes                                     | known                      | No           |
| 4   | Turn aborted with a card waiting     | `PENDING`             | `cancel` 200                                             | Yes                                     | known                      | No           |
| 5   | "Cancel" or abort while approving    | `PENDING`/`APPROVED`  | no cancel is sent; the write continues                   | **No**                                  | known when execute answers | On any error |
| 6   | "Cancel" or abort while executing    | `APPROVED`/`EXECUTED` | same                                                     | **No**                                  | as above                   | On any error |
| 7   | Expiry before approval               | `EXPIRED`             | approval 409 `INVALID_TRANSITION`, `state: EXPIRED`      | Yes, after the state is read            | known                      | Yes          |
| 8   | Expiry between approval and execute  | `EXPIRED`             | execute 409, `state: EXPIRED`                            | Yes, after the state is read            | known                      | Yes          |
| 9   | Execute times out or connection lost | any                   | none                                                     | **No**                                  | unknown until read         | **Yes**      |
| 10  | Server executed, answer lost         | `EXECUTED`            | none; GET `EXECUTED`                                     | No: it was recorded                     | known after GET            | **Yes**      |
| 11  | Cancel and execute race              | see section 4         |                                                          |                                         |                            |              |
| 12  | Repeated cancel or execute           | unchanged             | cancel 200 `REJECTED`; execute replays the stored result | n/a                                     | known                      | No           |
| 13  | Old card approves a newer proposal   | old one `SUPERSEDED`  | 409; each card holds only its own id and hash            | Yes for the old one                     | known                      | Yes          |
| 14  | New request while one is unresolved  | unchanged             | the panel starts no new write meanwhile                  | n/a                                     | n/a                        | n/a          |

When `GET` also fails, or shows `PENDING`/`APPROVED` and the server will not cancel, the outcome is **unknown**: the person is sent to the Customers or Receipts screen.

## 4. Races (code: row lock `FOR UPDATE` in approve, execute, cancel and the superseding propose)

| Race                                              | Winner                                                                                                                          | Loser receives                                                                                                               |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| cancel vs approve                                 | whoever locks first. Cancel first: `REJECTED`. Approve first: `APPROVED`, then the cancel also succeeds                         | approval: 409 `state: REJECTED`                                                                                              |
| cancel vs execute                                 | execute first: `EXECUTED` (never undone). Cancel first: `REJECTED`, nothing written                                             | cancel: 409 `state: EXECUTED`; execute: 409 `state: REJECTED`                                                                |
| execute vs execute                                | the first; one business effect                                                                                                  | another key: 200 replay of the stored result; same key: stored answer (`Idempotent-Replay`) or `IDEMPOTENCY_IN_PROGRESS` 409 |
| cancel vs cancel                                  | the first                                                                                                                       | 200 `REJECTED`                                                                                                               |
| expiry vs approve or execute                      | decided by the time the request's transaction started, not by when it got the lock. The database refuses both on an expired row | 409 `state: EXPIRED`                                                                                                         |
| new proposal vs a running execute                 | the propose waits for the lock; an `EXECUTED` row is left alone                                                                 | none                                                                                                                         |
| new proposal arrives between approval and execute | the old one becomes `SUPERSEDED`                                                                                                | execute: 409 `state: SUPERSEDED`                                                                                             |
| expiry sweep vs any of these                      | the sweep skips locked rows. It has no caller today                                                                             |                                                                                                                              |

## 5. What the browser does (tests: `tests/unit/assistant-write-state.test.ts`)

- After Confirm, "cancel" answers that the write cannot be cancelled; mic and panel close do not claim anything.
- For a model request the panel itself says "Saved" or "not recorded", whatever the model does next.
- A turn that asked for a write is never run again by the typed rules when the AI service fails.
- After an unknown outcome, that turn makes no further proposal.
- While a write is being saved, this panel proposes no other.
- While a confirmed write has no result yet, the browser is asked to warn before the page is left (section 8).
- On an error after approval: `GET`; if still open, `cancel`; if that is refused, `GET` once more.

## 6. MD-03: time limit on a hanging write (PROVISIONAL VALUE, not measured)

**Value: 60 seconds** for each of: approval, execution, and each `get` and `cancel` that settles them (`WRITE_TIME_LIMIT_MS`, `assistant-write-flow.js`).

**How it was decided.** On 2026-11-29 the session user instructed: no measurement exists, so use the standard value. Claude Code chose 60 seconds: it is what this repository already uses for its own outbound calls (`assistant-reasoning.ts`, the vision and model calls), and it is the documented default of nginx `proxy_read_timeout` and of the AWS Application Load Balancer idle timeout (checked from secondary sources, not the vendors' own pages). **It is not an industry standard for this operation and it is not measured.**

**What this does not settle.** The owner decision register still shows MD-03 as pending, owner "Assistant Platform Lead", to be measured first; the register is not changed here. MD-03's other numbers (rate, idle, answer size) are untouched. The value is to be reviewed with measurements (C6 and C7).

**Behaviour.** Running out of time is never failure and never cancellation: the request is not stopped and may still succeed. It only starts the reconciliation of section 2. `execute` is never repeated and no new proposal is made. An approval that answers late is never followed by an execution. If the state cannot be settled the outcome is **unknown**. In the worst case, where execute, get and cancel each hang, the person waits up to four limits (about 4 minutes) after the execution was sent.

**Not bounded:** `propose` and the capability check (nothing can be written by them).

**Server side:** no `statement_timeout` or request-processing limit is configured, so a server request can outlive the browser's wait.

## 7. What is checked, and when (decided and implemented 2026-11-29)

The session user approved E1, E2, E4 and the reload warning on 2026-11-29 and left D-T3b-05 unchanged. Evidence by execution: `tests/unit/assistant-proposal-execute-checks.test.ts` runs the real application functions and the real controller against a stand-in database. Row locks, row security, triggers and real concurrency are not exercised there.

| Check                                                     | propose      | approval     | execute              | replay of an executed result | get, cancel |
| --------------------------------------------------------- | ------------ | ------------ | -------------------- | ---------------------------- | ----------- |
| Token, active user, permissions resolved now (API guard)  | yes          | yes          | yes                  | yes                          | yes         |
| `ai.assistant.use` and the tool permission                | yes          | yes          | yes                  | **yes (E4)**                 | see note    |
| Branch scope                                              | yes          | yes          | yes                  | **yes (E4)**                 | see note    |
| Server switch `ASSISTANT_ALLOW_CHAT_WRITES`               | yes          | yes          | yes                  | no (nothing is written)      | no          |
| Same person, state, expiry, stored hash                   | n/a          | yes          | yes                  | same person                  | same person |
| Franchise AI switch and tool switch (`ai.assistant_chat`) | **yes (E1)** | **yes (E1)** | **yes (E1)**         | no (nothing is written)      | never       |
| Monthly AI quota                                          | **yes (E1)** | no           | no                   | no                           | never       |
| Chat receipt limit in force now                           | yes          | no           | **yes (E2)**         | no                           | no          |
| Recent sign-in (step-up, receipts)                        | reported     | yes          | no (E3, by decision) | no                           | no          |

Note: `get` and `cancel` check the person and `ai.assistant.use`, not the tool permission.

- **E1.** `assertAiSwitchedOn` (franchise switch, tool switch) and `assertAiQuota` are now separate; `assertAiAllowed` is both, unchanged for every other caller. The quota stops new proposals only, so a confirmed write is not lost to it. A refusal at approval or execution changes nothing: the proposal keeps its state until cancelled or expired.
- **E2.** The limit is checked in the write's own transaction, before the write begins. Absent or unset refuses every receipt. The limit is read at API start, so lowering it takes effect when the API restarts.
- **E3. Unchanged (D-T3b-05).** Approval needs a sign-in at most 900 s old; execution must happen within the proposal's 10 minutes, so the sign-in is then less than 1500 s old.
- **E4.** The replay of an executed proposal checks permissions and branch scope before returning the record. The controller also checks them before a same-key repeat is answered from the idempotency store.

**New answers of the contract:** `AI_DISABLED` 503 and `AI_TOOL_UNKNOWN` 404 on propose, approval and execute; `AI_QUOTA_EXCEEDED` 429 on propose; `AI_TOOL_DENIED` 403 on execute for the limit; `AI_TOOL_DENIED` / `FORBIDDEN` 403 on a replay without the permission or branch. No migration.

**Not covered by these decisions:** a same-key repeat of `propose` is still answered from the store (rows with name and mobile, to the same person) without re-checking; it creates nothing. `get` of an executed proposal returns the display rows to the same person without the tool permission. An administrator switching AI off between the check and the commit of an execution is not serialised against it.

## 8. Page reload, lost proposal id, uncertain execution

The proposal id, the hash and the idempotency keys live in the page's memory only. Nothing of them is stored, and there is no endpoint that lists a person's proposals.

| Reload happens               | Server afterwards                           | What the person is told                             | Risk                                        |
| ---------------------------- | ------------------------------------------- | --------------------------------------------------- | ------------------------------------------- |
| Card waiting                 | `PENDING`, expires                          | nothing; the card is gone                           | none: never approved                        |
| Sign-in redirect for step-up | `PENDING`, expires                          | nothing; ask again                                  | none                                        |
| Approval in flight           | `PENDING` or `APPROVED`, expires unexecuted | the browser warns first                             | none: `execute` is never sent               |
| Execute in flight            | may well finish and become `EXECUTED`       | the browser warns first; after leaving, **nothing** | **the person may not know it was recorded** |
| After "unknown outcome"      | whatever it was                             | the message is gone with the page                   | same                                        |

**Leave-page warning (implemented).** While a confirmed write has no result yet, the panel registers `beforeunload`. It is **best-effort protection of the person's attention, not a control**: the browser words the dialog, the person may leave anyway, mobile browsers and crashes may not show it at all, and it recovers nothing.

**After a reload the browser does nothing by itself** (tested): no `get`, no retry, no new proposal.

**What remains possible:** the person repeats the request. That is a new proposal with its own card and Confirm; the server does not recognise it as the same payment, and no duplicate-receipt check was found in `createReceipt`. **A payment can therefore be recorded twice.** The safeguard is the person looking at the Receipts screen first.

### Backlog (not implemented, needs a contract change and approval)

**Actor-scoped recovery list.** A read endpoint, e.g. `GET /assistant/proposals?recent=true`, returning only the caller's own proposals of the last minutes (id, action, state, display, times), under the same person and tenant rules as `get`, with the tool permission re-checked. The panel would use it after a load to say what happened. **Read only:** it must never approve, execute or propose.

## 9. Pending and limitations

- **MD-03 (section 6):** a provisional 60-second value is in the browser. The owner register is not updated and the value is not measured.
- Run on 2026-11-29: `tests/integration/m15-assistant-approval.test.ts`, 7 of 7, on a disposable PostgreSQL 16 cluster with every migration and the application role. It does not switch AI off, exhaust a quota or lower the limit, and it makes no HTTP call.
- **C6, not done:** database and HTTP integration tests: the 409 `state` over HTTP, the races of section 4, row security, triggers, idempotency under concurrency, and section 7 against real settings and real roles.
- **C7, not done:** real browser, including how the leave-page warning actually behaves.
- Recovery after a reload (section 8 backlog).
- "Saving" and "unknown" are remembered per open panel, not across tabs or reloads.
