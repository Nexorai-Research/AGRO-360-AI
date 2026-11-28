# WP-T3b: SI-04 and D-T3b-08 Retention Discrepancy: Formal Resolution Record (2026-11-27)

**Ruling in one line: the one-year period is a recorded owner input, not an approved policy and not a legally approved policy. It is not enforced anywhere, and it must not be treated as compliant or approved until SI-04 is approved in writing.** The discrepancy is resolved as a **record** (which statement prevails and why). The **policy** itself stays open (section 5).

This record is an engineering ruling about what the repository may claim. The policy authority is the owner with Legal Counsel; nothing here is legal advice and no approval is created.

## 1. The two statements that disagreed

| Statement | Where                                                                                                   | Says                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A         | `docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md` line 71 (D-T3b-08)                      | keep proposals and the transition log **1 year** from the proposal date, then erase or strip the personal fields   |
| B         | `database/migrations/0100_m15_assistant_proposal.sql` header, line 5                                    | "a retention job strips them **one year** after the proposal"                                                      |
| C         | the same header, line 17                                                                                | "The retention PERIOD and the job that applies it are **not decided (SI-04)**"                                     |
| D         | owner-decision file line 112                                                                            | "counsel's confirmation: confirm" is **"Confirmed by the session user. No counsel document is in the repository"** |
| E         | `WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md` R13, R14, R23; `assistant-proposals.ts` lines 11 and 561 | retention, the job and SI-04 are **pending owner and pending legal**; the period is "NOT decided here"             |

B and C contradict each other inside one file. A and D together show the one year came from the session user's confirmation, not from counsel.

## 2. Verification (done on 2026-11-27 against the current tree)

| Question                                                                                                                           | Finding                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does any code, migration, job or configuration enforce a period for assistant proposals?                                           | **No.** A search of `modules`, `apps`, `scripts`, `database`, `packages`, `infra` finds no interval, constant or job for it. The only period-like code belongs to other features (OCR keeps 8 years, `modules/ai/src/domain/ocr.ts:10`; the platform retention classes of UC-405, `modules/integration/src/domain/retention.ts`)                                                       |
| Is there a counsel document?                                                                                                       | **No** (line 112 says so; none found in the repository). The assistant also received none                                                                                                                                                                                                                                                                                              |
| What legal basis does the decision row cite?                                                                                       | commentary inside the row itself: a rule of the DPDP Rules 2025 (its in-force date marked "inferred"), CERT-In 2022 log guidance and PCI DSS 10.5.1. That commentary was written in an earlier standards-based answer and was **never verified by counsel or by the assistant**; it is not cited here as authority                                                                     |
| Does the word "approved" in the 0100 header ("the approved text of 2026-11-20") and in the authorization package cover the period? | **No.** It refers to the **representation** (which fields are stripped, which are kept), which the session user confirmed and the database enforces. It never covered the period                                                                                                                                                                                                       |
| Does the platform's own retention model cover assistant proposals?                                                                 | No data class exists for them (classes: `JOB_RUN`, `WEBHOOK_DELIVERY`, `IDEMPOTENCY`, `SERVICE_SAMPLE`, `INTEGRITY_RUN`, `API_USAGE`, `BACKUP_JOB`). The same file states that a person's data is **anonymised by the owning module through a deletion request, never removed** by a schedule. D-T3b-08 says "erase or strip": whether strip satisfies erase is a question for counsel |

## 3. Ruling: status of each item

| Item                                                                                                             | Status from today                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The representation (which keys are stripped, which stay, closed proposals only, once, database time, hash stays) | **Owner-confirmed by the session user; enforced by the database and tested.** Unchanged                                                                                                                                                                                            |
| The **one-year period** (and "from the proposal date")                                                           | **RECORDED OWNER INPUT. NOT AN APPROVED POLICY. NOT LEGALLY APPROVED.** Counsel unconfirmed; SI-04 open. Must not be quoted as a compliance basis, must not be implemented, hard-coded or scheduled                                                                                |
| 0100 header line 5 ("one year after the proposal")                                                               | **Non-binding descriptive text** (erratum E-0100-1). Where it conflicts with line 17 and with this record, **line 17 and this record prevail**. The file cannot be edited (it is frozen: its checksum is part of the authorization), so the erratum lives here and in the register |
| The word "approved" next to D-T3b-08 anywhere in the repository                                                  | means the representation only                                                                                                                                                                                                                                                      |
| "erase" versus "strip"                                                                                           | **open question for counsel**; the system implements strip only                                                                                                                                                                                                                    |
| The transition log's retention                                                                                   | **open**: log rows hold ids, state names and times, no personal data; whether they must be kept longer than the payload is a question for counsel                                                                                                                                  |
| Stored idempotency answers (M16) that may hold personal data                                                     | **open**, separate from the proposal tables (authorization package F9)                                                                                                                                                                                                             |

## 4. Effect on the work

1. **No code or migration change is needed or made.** The system already behaves as the ruling requires: it enforces a representation and no period.
2. **No job is built, scheduled or run** (the sweep and redaction functions have no caller). A destructive job needs an approved period first.
3. When SI-04 is approved the period must arrive as **configuration with a stated floor**, not as a literal in code. Adding an assistant class to the UC-405 retention model, or a separate setting, is a design decision for the owner; both are open and neither is chosen here.
4. The corrections to other documents: `WP-T3B_OWNER_DECISIONS_2026-11-20.md` gets an update entry with this ruling; `WP-T3B_FINAL_RELEASE_READINESS_REPORT.md` section 3 and `WP-T3B_FINAL_ACCEPTANCE_AND_BLOCKER_REGISTER.md` (H3) already say "pending owner and counsel" and now cite this record. No other document asserts the period as approved (searched).

## 5. When the discrepancy is closed

It is closed **only** by a signed SI-04 policy. Required content: the period and what it counts from; the legal basis in counsel's words; erase versus strip; the position for log rows and for stored idempotency answers; legal-hold behaviour; the job owner, cadence, batch limits, failure handling and alert route; a dry-run requirement with an approver before the first destructive run. Until then the status is **OPEN-POLICY** and `ASSISTANT_ALLOW_CHAT_WRITES` stays OFF.

```
SI-04 policy decision
  Retention period and start:   ______________________________
  Erase / strip / both:         ______________________________
  Legal basis (counsel):        ______________________________
  Log rows and idempotency answers:  ______________________________
  Job owner, cadence, failure route:  ______________________________
  Legal Counsel (name, role, date):   ______________________________
  Product/Platform Owner (name, role, date):  ______________________
  Database Owner (job login and role, date):   ______________________
```
