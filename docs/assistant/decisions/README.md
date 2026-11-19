# Owner Decision Record - 2026-11-18

Status: **DECIDED by the owner** ("sab recommended": the recommended option of each question was accepted). Recorded by the assistant; applies to `prs/` and `arch/`.

| #   | Decision                                                | Outcome                                                                                                                                                                                                                                                                  | Affects                                         |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| 1   | Where writes execute (ADR-AR-07)                        | **Option A**: the browser executes with the person's own token, but only after the server issues a single-use approval bound to the exact payload (tenant, actor, action, target, payload hash, versions, expiry). Server-side delegated credentials are not introduced. | ADR-AR-07, FR-ACT-05, FR-ACT-06, CMP-23, CMP-24 |
| 2   | External processing of business data (PD-09, ADR-AR-03) | **Allowed only** for minimised, classified data, after a notice is shown; personal data is off by default. Provider choice and terms remain undecided; an approver must still be named.                                                                                  | PD-09, FR-VOI-11, SR-06, SR-10, ADR-AR-03       |
| 3   | Chat permission (PD-05, PD-04)                          | Chat requires `ai.assistant.use`; Cashier, HR Manager, Field Officer and Auditor receive it by default.                                                                                                                                                                  | FR-GOV-05, personas PE-09, PE-11                |
| 4   | Writes in chat (PD-06)                                  | `add_customer` and `record_payment` stay. `record_payment` needs server-side approval; `add_customer` needs confirmation.                                                                                                                                                | ACT-E-01, ACT-E-02                              |
| 5   | Spoken confirmation (PD-08)                             | Never sufficient; a tap is required for every write.                                                                                                                                                                                                                     | FR-VOI-10                                       |
| 6   | Never-executed actions (PD-11)                          | Confirmed: posting, supplier payments, payroll, tax filing, price changes taking effect, direct stock-ledger changes, platform administration.                                                                                                                           | FR-ACT-10, Category D                           |
| 7   | Retention (PD-07)                                       | History and memory are off by default; history 30 days if enabled; memory items expire in 180 days.                                                                                                                                                                      | FR-CNV-11, FR-MEM-*, NF-15, ADR-AR-09           |
| 8   | Roadmap (PD-01)                                         | **Still open:** the approved 12-phase roadmap file has not been supplied.                                                                                                                                                                                                | Release plan                                    |

Also verified on request: **PD-15** - the credit module's public port exports interest runs (`listInterestRuns`, `getInterestRun`, `createInterestRun`, `waiveInterestLine` in `modules/credit/src/public/index.ts`); overdue interest (UC-163) is DONE and off by default (`docs/modules/M09-status.md`). The assistant may **read** interest; creating a run or waiving interest is a credit adjustment and stays outside the assistant (Category D).

Still open: PD-10, PD-12 to PD-14, PD-16 to PD-20, ADR-AR-03 (provider), ADR-AR-09 (mechanism), ADR-AR-10, ADR-AR-12, ADR-AR-13, module owner names, deployment topology.

## Blanket approval of pending items (owner, 2026-11-18)

The owner stated: "previous prompt ke jo bhi approval pending honge mai abhi approve krta hun". Recorded as follows.

**Approved:** the Prompt 00 baseline (`baseline/`), the Prompt 01 product requirements (`prs/`) including the proposed defaults not otherwise decided, and the Prompt 02 architecture (`arch/`) including every ADR that was PROPOSED. Their status changes from PROPOSED to APPROVED (owner, 2026-11-18).

**Not changed by this approval, because they need information and not a yes:** the approved 12-phase roadmap file (PD-01); names of module owners and roles (MD-01 of Prompt 03); reasoning provider selection and the approver and terms for external processing (ADR-AR-03, PD-09 remainder); deployment topology and shared limits (ADR-AR-13); storage mechanism for conversation and memory (ADR-AR-09); knowledge retrieval mechanism and sources (ADR-AR-10, PD-14); speech processing location (ADR-AR-12); numeric targets (PD-12); quota unit (PD-13); audit chain (PD-10). These remain open and are carried in the unresolved-decision registers.

## Approval of Prompt 03 and Prompt 04 deliverables (owner, 2026-11-18)

- **Prompt 03 (`modules/`)**: treated as approved. The owner's Prompt 04 instructions name the Prompt 03 outputs as "verified and approved".
- **Prompt 04 (`security/`)**: approved by the owner ("approved").

Not changed by these approvals, because each needs information and not a yes: SI-01 (reasoning service approver and terms), SI-02 (speech and vision vendor terms), SI-03 (encryption at rest), SI-04 (audit chain and retention, PD-10), SI-05 (shared limits, topology), MD-01 (named owners), MD-02 to MD-08 of the module set, and the roadmap file (PD-01). They stay in their registers.

## Owner statement in Prompt 07 (2026-11-18)

The owner's Prompt 07 text names the outputs of Prompt 00 to Prompt 06 as "the approved outputs" and "the authoritative engineering baseline". Recorded as: **documents of Prompt 00 to Prompt 06 are approved by explicit owner statement** (this resolves validation condition C1, the inferred approvals of `modules/` and `contracts/`). The same text says the validation phase achieved "ARCHITECTURE FOUNDATION ACCEPTED"; the actual Prompt 06 report states "B. ARCHITECTURE FOUNDATION ACCEPTED WITH CONDITIONS". The discrepancy is recorded in `governance/01`; the report's status is not changed. The owner's statement does not decide the open items VF-01 to VF-05 and conditions C2 to C8, which stay open.

## Owner approval of the Prompt 10 recommendations (owner, 2026-11-19)

The owner stated: "all recommended approved hai". Recorded as approval of the recommended option of each item in `closure/OWNER_DECISION_REGISTER.md`:

| Item  | Approved option                                                                          | Still open after this approval                                             |
| ----- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| VF-01 | API-layer execute step that verifies the approval (at least for `record_payment`)        | Detailed design and ST-15, ST-16 tests                                     |
| VF-04 | `add_customer` stays Class C with server-side approval                                   | Documents already say so; decision text item 4 is superseded for this tool |
| VF-02 | Decide the approval record after VF-01 (as recommended)                                  | The data design itself and a separately approved migration                 |
| VF-10 | Grant `ai.assistant.use` by default first, then require it                               | Seed change implementation and a test that each role can chat              |
| VF-06 | Map proposed codes to existing codes; new code only with a status mapping                | The full mapping table (WP-T9)                                             |
| MD-08 | No CI workflow change (unit tests required, integration post-merge)                      | None                                                                       |
| MD-03 | Measure first                                                                            | Numeric values: none exist yet                                             |
| VF-03 | The recommendation was "needs information": no approver or terms were given              | Approver, terms, retention, residency: STILL OPEN                          |
| WP-F4 | Option C (conversation kept on close; pending cards cancelled; hints drop on navigation) | Idle limit: not given; F4 stays unconnected until it is stated             |

Not approved by this statement: committing the Prompt 09 work (no recommendation was made), any implementation start, and any migration. Each package still needs an explicit start instruction.
