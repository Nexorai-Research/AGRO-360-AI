# WP-F4 Conversation Lifecycle Decision

Category B: product behaviour, needs the product owner. Status: PENDING OWNER APPROVAL. WP-F4 stays as built: `apps/web/src/assistant-session.js` and `tests/unit/assistant-session.test.ts` (5 tests) are untouched and not connected to the panel. No temporary behaviour was added.

## The concern, checked against the code

Read-only evidence from `apps/web/src/assistant.js`:

- Closing the panel (`open(false)`, lines about 703 to 720) only hides it, stops the microphone and cancels speech. It does not clear anything.
- The conversation is the in-memory `history` array of the page (line about 455). It is changed only by a turn (push, or truncation back to a mark on failure).
- No `localStorage` or `sessionStorage` use was found in the assistant files.
- So today a conversation survives closing and reopening the panel and survives navigation inside the single-page app. It is lost on a page reload or sign-out (by loss of page state; not verified by running the browser).

Conclusion: the Prompt 09 concern is correct. If `closeSession` from WP-F4 were called when the panel closes, closing would drop the conversation, a visible change from today. The F4 model does not force that: closing is a function the caller chooses when to call. The decision is when the caller should call it.

## What F4 provides

Pure functions with the time passed in: create an open session; touch; idle check against a caller-supplied limit; hints valid only for the route they came from; pending proposals with expiry; resolve; close (drops hints, cancels pending, returns the cancelled ids). It stores no conversation text and decides no number.

## Assessment of the fourteen points

| #   | Point                       | Today (verified)                                                                | Implication for the decision                                                                                                             |
| --- | --------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Conversation ownership      | The page owns `history` in memory; the server holds none.                       | Any lifecycle that keeps text beyond the page is new storage (WP-T4).                                                                    |
| 2   | Conversation lifecycle      | Starts at first turn; ends by reload or sign-out.                               | F4 adds explicit open and closed states.                                                                                                 |
| 3   | Panel lifecycle             | Hide and show only.                                                             | Closing the panel and ending a conversation are separate ideas today.                                                                    |
| 4   | Session persistence         | None beyond the page.                                                           | Persistence is WP-T4, blocked by ADR-AR-09 and SI-03; retention default is decided (item 7: history off by default, 30 days if enabled). |
| 5   | Reopening                   | Same conversation.                                                              | Changing it is a visible change.                                                                                                         |
| 6   | Navigation                  | Conversation kept; screen hints are scanned per turn (not verified in detail).  | F4 drops hints on route change, which is safe and invisible.                                                                             |
| 7   | Multiple tabs               | Each tab has its own page memory (inferred, not tested).                        | No cross-tab sharing exists; none is proposed.                                                                                           |
| 8   | Authentication changes      | Sign-out reloads the app (not verified).                                        | A session should end on sign-out under every option.                                                                                     |
| 9   | Tenant context              | Tenant comes from the token on every call.                                      | A conversation must never outlive a change of person or franchise; F4 has no tenant field.                                               |
| 10  | Session expiration          | None for the conversation.                                                      | An idle limit is a number: owner decision (relates to MD-03).                                                                            |
| 11  | Recovery after interruption | Lost with the page.                                                             | Recovery needs persistence (WP-T4).                                                                                                      |
| 12  | Retention and privacy       | Text exists only in the browser memory.                                         | Any persistence needs the retention rules and encryption decision (SI-03).                                                               |
| 13  | User expectations           | People can close and reopen to continue.                                        | Dropping on close contradicts that habit; keeping forever has privacy and stale-context cost.                                            |
| 14  | Testability                 | F4 is covered by 5 pure tests; panel behaviour is not tested in a real browser. | Wiring needs a browser-level test, not yet available.                                                                                    |

## Options

| Option | Behaviour                                                                                                                     | Advantages                                                              | Disadvantages / risks                                                             | Reversibility |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------- |
| A      | Closing the panel ends the session (conversation dropped, pending proposals cancelled)                                        | Cleanest privacy; simplest rule                                         | Changes today's behaviour; losing a half-finished task by a misclick              | Easy          |
| B      | Closing only hides the panel; the session ends on idle limit, sign-out, change of person, or explicit "new conversation"      | Matches today for normal use; safe on sign-out                          | Needs an idle number (owner) and an explicit new-conversation control (UX change) | Easy          |
| C      | As B, but the pending proposals (confirmation cards) are always cancelled when the panel closes, and hints drop on navigation | Same as B, and a closed panel can never leave a write waiting for a tap | Slightly more rules than B                                                        | Easy          |
| D      | Conversation survives reload (persistence)                                                                                    | Recovery after interruption                                             | New storage; blocked by WP-T4, ADR-AR-09, SI-03, retention rules                  | Hard          |

Options A to C are browser-memory only and need no new storage. D is not a WP-F4 decision.

## Recommendation (proposal, not approved)

Option C. Evidence: it keeps today's behaviour for the conversation text (verified above), uses the F4 functions for what they were built for (hints per route, expiring pending proposals, end on sign-out), and removes the one real risk of a hidden panel: a write proposal that waits for a tap while nobody can see it. It needs one number from the owner (the idle limit) and none that I can derive from the repository.

## Gate

- Do not connect F4 until the product owner chooses an option and an idle limit (or states none).
- Do not remove or rewrite the F4 tests.
- When wired, add a browser-level check; none exists today.

## Approval record

| Item                 | Value                  |
| -------------------- | ---------------------- |
| Decision             | PENDING OWNER APPROVAL |
| Chosen option        | not chosen             |
| Idle limit           | not set                |
| Approved by and date | none                   |
