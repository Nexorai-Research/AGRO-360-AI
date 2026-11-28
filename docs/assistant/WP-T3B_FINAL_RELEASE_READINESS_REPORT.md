# WP-T3b: Final Release Readiness Report (2026-11-27)

**Result: RELEASE NOT AUTHORIZED. Not "release ready", not "released".** The rules of the assignment for "release ready" are listed with their actual state.

## 1. Gates for RELEASE READY

| Required                                                         | State       | Evidence or gap                                                                                                       |
| ---------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------- |
| Required security review approved                                | **NOT MET** | no independent human review (V4); the two R1 decisions are reported, unverified, with an unreconciled risk owner (H1) |
| All required database environments verified                      | **NOT MET** | workstation only (C0); EC2, staging, production, shared/demo, other developers NOT ACCESSIBLE (C1 to C5)              |
| Migration authorization approved                                 | **NOT MET** | package prepared, blank (E1)                                                                                          |
| Backup and recovery requirements satisfied                       | **NOT MET** | no backup identity, timestamp, verification or restore test exists for any environment                                |
| Retention and SI-04 approved                                     | **NOT MET** | section 3                                                                                                             |
| Browser/integration verification complete or explicitly accepted | **NOT MET** | browser/E2E not run (V2); three unrelated integration failures remain (V1)                                            |
| Release Authority approved                                       | **NOT MET** | none given                                                                                                            |

## 2. What is ready

Everything the repository can do on its own, verified on a disposable PostgreSQL 16.16: migrations `0100`/`0101` with checksums, the lifecycle controls, the paged sweep, the approved migration workflow (manifest, preflight, one transaction, role/environment/database/commit checks, evidence, governance marker that closes the plain runner), the deployment changes, the read-only evidence collector, the staging plan. See `WP-T3B_FINAL_CLOSURE_EXECUTION_REPORT.md`.

## 3. SI-04 retention and legal decision package (decisions are not made here)

**What the repository actually holds** (none of this was invented):

| Topic                                         | Source                                                                                                                                                                                                                                                                   | State                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Retention of proposals and the transition log | `docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md:71`, D-T3b-08: keep "1 year from the proposal date, then erase or strip the personal fields (name, mobile, village, GSTIN, reference), keeping ids, action, amount, hash, state and times"                | recorded owner decision, "confirmed by the session user"; line 112: **no counsel document is in the repository** |
| What the database accepts as "strip"          | `0100` guard: removes exactly those keys from the payload, empties the display, stamps the database time, only on a closed proposal, once; the stored hash stays (hash of the original)                                                                                  | implemented and tested (`m15-assistant-proposal-event-redaction.test.ts`)                                        |
| The period and the job                        | `0100` header: "The retention PERIOD and the job that applies it are not decided (SI-04) and are not in this file"; `assistant-proposals.ts` `redactClosedAssistantProposal` is one safe operation with **no caller**; `expireStaleAssistantProposals` has **no caller** | no job exists, nothing scheduled, nothing deleted                                                                |
| SI-04 (audit chain and retention, PD-10)      | `WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md` R13, R14, R23: "PENDING OWNER / PENDING LEGAL"                                                                                                                                                                            | open                                                                                                             |
| Other personal data                           | authorization package F9: stored idempotency answers (M16) may hold personal data; no retention job                                                                                                                                                                      | open                                                                                                             |

**Formally resolved as a record in `WP-T3B_SI04_D-T3B-08_DISCREPANCY_RESOLUTION.md`: the one-year period is a recorded owner input, NOT an approved and NOT a legally approved policy; it is enforced nowhere and stays OPEN-POLICY until SI-04 is signed.** The two statements ("1 year" in D-T3b-08 and "period not decided" in the migration header) are compatible only as: **a period was recorded as an owner decision pending counsel and SI-04; the mechanism and approval to run it are not decided.** No period was added, changed or scheduled by the assistant.

**Decisions needed (owner: Product owner with Legal Counsel; Database Owner for the job):**

1. Confirm or change the period of D-T3b-08, and what it counts from (proposal date as written; creation, closure or redaction time).
2. Counsel's written position: legal basis, whether the log rows (ids, states, times; no personal data) must be kept longer than the payload, preservation duty for audit evidence versus erasure duty for personal data, and whether "strip" satisfies "erase".
3. Whether stored idempotency answers (M16) fall under the same rule.
4. The redaction job: who owns it, which role runs it (R1 option C/B interplay), cadence, how a batch is limited, and what happens on failure (the sweep returns `failed` ids; nothing stores them durably; an alert route is needed).
5. The expiry sweep job: the same four points; the application already treats a time-expired proposal as expired everywhere, so the sweep is bookkeeping, not safety.
6. A dry-run requirement before the first destructive run: how many rows, which tenants, approved by whom.

**Acceptance:** a signed policy naming period, start, owner, cadence, failure handling, and counsel's note; only then may a job be built, and its first run needs the approvals in 5 and 6. Until then no job is scheduled and no personal field is removed.

## 4. Order that would make the release ready

H1 (reconcile risk owner and deliver the two emails) then V4 (independent review) and C-series evidence (collector output for every environment) then H3 (SI-04 and counsel) then E1 (backup, restore test, Database Owner block) then V2 (browser verification on a disposable stack) then E2 (Release Authority). Application release with the flag OFF can precede the migration (`WP-T3B_FINAL_MIGRATION_AUTHORIZATION_PACKAGE.md` section 9); enabling writes is a separate, later decision (E3).

## 5. Final safety

`ASSISTANT_ALLOW_CHAT_WRITES` OFF; no persistent database modified (the persistent workstation database received only read-only queries: the collector and `--status`); no persistent migration; no deployment; no credential rotated; nothing staged, committed or pushed; no approval fabricated.
