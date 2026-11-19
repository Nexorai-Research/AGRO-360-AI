# Owner Decision Impact Analysis

How each pending decision affects delivery. Details and original texts are in `OWNER_DECISION_REGISTER.md`. This file does not approve anything.

## Compact approval table

Each row can be approved on its own. Rows depend on one another only where stated.

| #   | Decision | What you are asked to decide                                                 | Options (original)                                      | Proposal                     | Blocked until approved                 | Authority                             |
| --- | -------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------- | -------------------------------------- | ------------------------------------- |
| 1   | VF-01    | Where the server checks approval before a chat write runs                    | 1 API-layer execute step; 2 browser-only confirmation   | 1 (at least for payments)    | WP-T3b                                 | Security Lead, Architecture owner     |
| 2   | VF-04    | Is `add_customer` Class C with server approval, or a confirmation only?      | 1 Class C with approval; 2 reclassify, update documents | 1                            | WP-T3b (customer path)                 | Product owner, Security Lead          |
| 3   | VF-02    | How a chat approval is recorded (only after 1)                               | decide the record; migration approved separately later  | decide after 1               | WP-T3b if option 1 of VF-01            | M15 owner                             |
| 4   | VF-10    | Approve the seed change that grants `ai.assistant.use`, then require it      | grant first, then require                               | as stated                    | tightening the chat permission         | M02 owner                             |
| 5   | VF-06    | Approve mapping the 15 codes to existing codes                               | map; or add a code with a status mapping                | map                          | WP-T9 contract correction              | Contract owner                        |
| 6   | MD-08    | Keep CI as is (unit required, integration post-merge)                        | required gate; post-merge gate                          | no change                    | nothing technical; closes the question | Engineering lead                      |
| 7   | MD-03    | Numeric caps and timeouts                                                    | none given; values after measurement                    | measure first                | cap work in WP-T2b                     | Assistant Platform Lead               |
| 8   | VF-03    | Name approver and record terms, retention, residency for external processing | none given                                              | needs information            | any release that sends data out        | Business owner, Data Protection Owner |
| 9   | WP-F4    | Lifecycle of a conversation when the panel closes                            | see `WP_F4_CONVERSATION_LIFECYCLE_DECISION.md`          | option C (see that document) | wiring WP-F4, WP-T4                    | Product owner                         |

## Impact by area

| Area      | Decisions that touch it           | Note                                                                                 |
| --------- | --------------------------------- | ------------------------------------------------------------------------------------ |
| Business  | VF-03, VF-04, MD-03, WP-F4        | Release of external processing; cost caps; what a user may expect from the panel.    |
| Technical | VF-01, VF-02, VF-06, MD-03, MD-08 | A new server step, a possible later migration, error vocabulary, caps, CI placement. |
| Security  | VF-01, VF-02, VF-03, VF-04, VF-10 | Approval enforcement, auditability, permissions, privacy.                            |
| UX        | VF-04, VF-10, WP-F4               | Confirmation card versus approval step; lock-out risk; conversation after closing.   |

## Dependency order

```
VF-01 -> VF-02 -> (later, separate) migration approval
VF-01 + VF-04 -> WP-T3b
VF-10 is independent of VF-01..04
VF-06 -> WP-T9 (with VF-05, 07, 09, 23, KC-03, KC-08, still open)
MD-03, MD-08, VF-03 are independent of the others
WP-F4 lifecycle -> WP-T4 (with ADR-AR-09 and SI-03)
```

Decisions 4 to 8 can be approved without waiting for 1 to 3.

## Cost of waiting

None of the eight is a defect in the delivered foundation. Waiting leaves the chat writes protected by the existing person's-token checks and the on-screen confirmation (Prompt 09 limitation 4), and leaves VF-03 as a release gate.
