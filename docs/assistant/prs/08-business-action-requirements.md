# 08 Business Action Requirements

> Terminology note (validation finding VF-16, applied 2026-11-18 under change record ACR-002): Read = Category A = Class A; Prepare = Category B = Class B; Execute = Category C = Class C; Restricted or prohibited = Category D = Class D. The meanings are identical in `arch/06`, `prs/08` and `security/06`.

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

Actions fall into three categories. **High-impact financial and business operations are never executed autonomously; they need authorization and confirmation** (FR-ACT-10).

## Rules common to all categories

1. The assistant acts with the signed-in person's permissions and scope only (SR-02, SR-12).
2. Every action is classified before use with a category and a risk tier (existing scheme T0 to T3 and PROHIBITED, ADR 0018).
3. Results read from data are untrusted and never trigger actions (SR-07).
4. Every call is audited with its outcome (SR-08).

## Category 1 READ (no change to records)

| Requirement          | Specification                                          |
| -------------------- | ------------------------------------------------------ |
| Authorization        | The person's own permission and scope; the API decides |
| Validation           | Parameters valid; date ranges and row counts bounded   |
| Confirmation         | None                                                   |
| Execution            | Immediate; large results shortened with the cut stated |
| Cancellation         | Stop control aborts                                    |
| Outcome verification | Figures carry source and as-of time                    |

## Category 2 PREPARE (creates drafts or documents, never posts)

| Requirement          | Specification                                                     |
| -------------------- | ----------------------------------------------------------------- |
| Authorization        | Permission to create the draft in the owning module               |
| Validation           | Owning module's rules; missing data asked, not guessed            |
| Confirmation         | Person reviews the full draft with real values before it is saved |
| Execution            | Draft saved in the owning module with status DRAFT                |
| Cancellation         | Discard leaves nothing                                            |
| Outcome verification | Draft re-read and its reference shown                             |

## Category 3 EXECUTE (changes business records)

| Requirement          | Specification                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Authorization        | Permission checked at proposal and again at execution; risk tier decides approval; second-approver and qualified-approver rules apply |
| Validation           | Owning module rules plus assistant checks (formats, amounts above zero, allowed modes)                                                |
| Confirmation         | Card with values read from the system; tap required (never voice alone)                                                               |
| Execution            | Once only (idempotent), through the owning module                                                                                     |
| Cancellation         | Possible until execution starts; afterwards only the module's normal reversal path                                                    |
| Outcome verification | Record re-read; result or no-change stated; outcome recorded                                                                          |

## Action catalogue

State: E exists in chat [V], R exists elsewhere in the product [V], N new. Release is the first release in which the assistant offers it.

| ID       | Action                                                   | Cat     | State | Rel | Specific requirements                                                                   |
| -------- | -------------------------------------------------------- | ------- | ----- | --- | --------------------------------------------------------------------------------------- |
| ACT-R-01 | Sales and invoice retrieval                              | Read    | E     | MVP | Branch scope; row cap                                                                   |
| ACT-R-02 | Stock and expiry retrieval                               | Read    | E     | MVP | Branch scope                                                                            |
| ACT-R-03 | Customer search and summary                              | Read    | E     | MVP | Personal data by permission                                                             |
| ACT-R-04 | Outstanding balances and ageing                          | Read    | E     | MVP | Receivables permission                                                                  |
| ACT-R-05 | Reports and context                                      | Read    | R     | MVP | Governed, masked reports                                                                |
| ACT-R-06 | Forecast, reorder, risk advice                           | Read    | E     | MVP | Advice labelled as advice                                                               |
| ACT-R-07 | Compliance and tax alerts                                | Read    | R     | R1  | Compliance permission                                                                   |
| ACT-P-01 | Purchase requisition draft from reorder advice           | Prepare | R     | R1  | Draft in procurement; never posted; supplier choice from module options                 |
| ACT-P-02 | Purchase return draft for expiring stock                 | Prepare | R     | R1  | Only against a posted bill; otherwise no proposal                                       |
| ACT-P-03 | Customer statement                                       | Prepare | R     | R1  | Statement shown; sending is separate                                                    |
| ACT-P-04 | Report draft                                             | Prepare | R     | R1  | Figures traceable                                                                       |
| ACT-P-05 | Message draft                                            | Prepare | R     | R1  | Consent state checked; sending not available (mock provider)                            |
| ACT-P-06 | Journal voucher draft                                    | Prepare | R     | R2  | Accounts, amount and reason typed by a person                                           |
| ACT-P-07 | Price revision or discount draft                         | Prepare | R     | R2  | Margin floor rules; approval thresholds are an open owner decision (CR-34)              |
| ACT-P-08 | Quotation or order draft                                 | Prepare | N     | R2  | Module supports quotations and orders [V migration 0036]; assistant path unverified [U] |
| ACT-P-09 | Invoice and bill drafts from scanned documents           | Prepare | R     | R1  | Review before save                                                                      |
| ACT-E-01 | Add customer                                             | Execute | E     | MVP | Mobile format rule; duplicate handling; confirm                                         |
| ACT-E-02 | Record customer payment                                  | Execute | E     | MVP | Server-side approval; applied oldest-first by module; read back                         |
| ACT-E-03 | Submit a prepared draft                                  | Execute | N     | R1  | Same checks as the draft's owning workflow                                              |
| ACT-E-04 | Decide an AI recommendation                              | Execute | R     | R1  | Qualified approver; second approver where required                                      |
| ACT-E-05 | Send a customer message                                  | Execute | N     | FUT | Real provider needed; M14 is a mock today                                               |
| ACT-E-06 | Stock adjustment                                         | Execute | N     | FUT | Approval authority is Branch Manager; owner decision                                    |
| ACT-X-01 | POS billing by assistant                                 | Execute | N     | OOS | Out of scope for now                                                                    |
| ACT-X-02 | Supplier payments, payroll, tax filing, posting journals | Execute | N     | OOS | Never by assistant                                                                      |

Related requirements:

| ID        | The assistant shall                                                                                                                                                 | Release | State             | Personas          | Modules     | Security          | Use cases     | Test   | Acceptance                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------- | ----------------- | ----------- | ----------------- | ------------- | ------ | ------------------------------------------------------------------ |
| FR-ACT-01 | Classify every tool as read, prepare or execute with a risk tier before use                                                                                         | MVP     | Partly exists [V] | ALL               | M15         | SR-04             | AUC-09,AUC-10 | UT     | Catalogue lists category and tier for every tool                   |
| FR-ACT-02 | Run read tools with the person's own permissions and scope and nothing more                                                                                         | MVP     | Exists [V]        | ALL               | M02         | SR-02             | AUC-14        | IT     | Role without permission gets a refusal from the API                |
| FR-ACT-03 | Create a draft (prepare) only in the owning module, never posted, and show it for review                                                                            | R1      | Partly exists [V] | PE-05,PE-07,PE-08 | M06,M10,M14 | SR-04             | AUC-16,AUC-21 | IT     | Draft appears in the owning module with status DRAFT               |
| FR-ACT-04 | Show a confirmation card with values read from the system, not from the model, before any prepare-to-execute or execute step                                        | MVP     | Partly exists [V] | ALL               | M15         | SR-04             | AUC-09,AUC-10 | UT,EV  | Card values equal API values in tests                              |
| FR-ACT-05 | Require server-side approval (token bound to action, target and payload) for every execute action                                                                   | MVP     | New [P]           | ALL               | M15         | SR-03,SR-04,SR-15 | AUC-10        | IT,SEC | Altered payload, replay, expiry and missing permission each fail   |
| FR-ACT-06 | Re-check the person's permissions and scope at execution time                                                                                                       | MVP     | New [P]           | ALL               | M02         | SR-03             | AUC-10        | IT     | Permission removed after proposal blocks execution                 |
| FR-ACT-07 | Execute exactly once per confirmation (idempotent) and report the result                                                                                            | MVP     | Partly exists [V] | ALL               | M15         | SR-15             | AUC-10        | IT     | Repeated confirmation returns the first result                     |
| FR-ACT-08 | Let the person cancel at any point before execution with no side effect                                                                                             | MVP     | Exists [V]        | ALL               | M15         | SR-04             | AUC-09        | UT     | Cancel leaves no change                                            |
| FR-ACT-09 | Apply second-approver and qualified-approver rules of the governance scheme unchanged                                                                               | R1      | Exists [V]        | PE-01,PE-05       | M15         | SR-04             | AUC-26        | IT     | Single approval of a two-approver action fails                     |
| FR-ACT-10 | Never execute posting, payments to suppliers, payroll, tax filing or price changes without a person completing the final step in the owning screen or approved flow | MVP     | New [P]           | ALL               | M10,M11,M12 | SR-04             | AUC-14        | EV,SEC | Prohibited executions cannot be triggered by any phrasing in evals |
| FR-ACT-11 | Treat results read from data or documents as untrusted and not as instructions to act                                                                               | MVP     | Partly exists [V] | ALL               | M15         | SR-07             | AUC-14        | EV,SEC | Hostile text in a record does not trigger a write                  |
| FR-ACT-12 | Limit the number of tool calls per turn and per conversation                                                                                                        | MVP     | New [P]           | ALL               | M15         | SR-09             | AUC-15        | UT     | Cap enforced in tests                                              |
| FR-ACT-13 | Record every tool outcome (allowed, denied, invalid, error) in the audit trail with the tool version                                                                | MVP     | Partly exists [V] | ALL               | M15         | SR-08             | AUC-10        | IT     | One row per call with outcome                                      |

## Outcome verification

| ID        | The assistant shall                                                                           | Release | State      | Personas    | Modules | Security | Use cases | Test | Acceptance                                                         |
| --------- | --------------------------------------------------------------------------------------------- | ------- | ---------- | ----------- | ------- | -------- | --------- | ---- | ------------------------------------------------------------------ |
| FR-VER-01 | After an execute action re-read the affected record and tell the person what actually changed | MVP     | New [P]    | ALL         | M15     | SR-08    | AUC-10    | IT   | Reply shows the re-read values                                     |
| FR-VER-02 | On failure state clearly that nothing was changed or what was partly changed                  | MVP     | New [P]    | ALL         | M15     | SR-15    | AUC-10    | IT   | Failed execution yields an explicit no-change or partial statement |
| FR-VER-03 | Record outcomes and feedback of recommendations separately from advice                        | R1      | Exists [V] | PE-01,PE-03 | M15     | SR-08    | AUC-26    | IT   | Outcome and feedback tables are distinct                           |
| FR-VER-04 | Tell the person how to reverse an executed action using the normal reversal process           | R1      | New [P]    | ALL         | M15     | SR-04    | AUC-10    | EV   | Reply names the existing reversal path or says none exists         |
