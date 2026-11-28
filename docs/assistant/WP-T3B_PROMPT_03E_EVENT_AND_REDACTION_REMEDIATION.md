# WP-T3b Prompt 03E: Remediation of N1 (service event integrity) and N2 (safe redaction), 2026-11-26

**This report is not an approval and not an authorization.** The same assistant wrote the migration, the code, the tests and this report. Nothing here is independently reviewed, security-approved, approved by a database owner, or authorized. Nothing was committed, pushed, fetched, staged or unstaged; nothing was applied to a persistent database; nothing was deployed. The test cluster was a throw-away container, started with the repository's own container arguments and removed afterwards.

## 1. Baseline Git state (before any edit)

Branch `145-ai-completion-01`, HEAD `ae4c276`. Staged: one change, `R100 0099_m15_assistant_proposal.sql -> 0100_m15_assistant_proposal.sql`. Unstaged tracked: 14 entries. Untracked: 16 entries, including `docs/sales/` (two files) and the PyYAML wheel. The index blob of the migration was the first 0099 text (`e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a`, 7494 bytes); the working tree was `f4f8223c0ce2f3056c62b3f7a3c61612c0aa8cb49980737e5e79d518248b820b` (19030 bytes, LF only). `.tmp-smoke/disposable-cluster.env` has the same hash before and after (`dc3f725748be1603`); the cluster was started by hand with `docker run`, so that file was not rewritten.

**Was the migration ever applied to a persistent database?** The repository cannot prove it was not. Evidence: `origin/main` has no such migration; the file exists only on this unpushed local branch; the remote branch `107-…` carries the first text under the name `0088_m15_assistant_proposal.sql` (a different version string, so a database that had applied it would show a different row in `schema_migrations`). I therefore edited the file in place **on the basis of "no evidence of persistent application", not "proven never applied"**; the package (section 11b) gives the database owner the exact query to run in each persistent environment, and says STOP and write a forward migration if any row appears. **Found while checking (new finding N3):** the unmerged branch `92-unified-ai-assistant-engineering` carries `0079_m15_assistant_proposals_memory.sql`, which creates a **different** table named `ai.assistant_proposal`. It is in neither `origin/main` nor this branch. If any environment applied it, this file's `CREATE TABLE` would fail there. Not renamed here (out of scope); recorded as open.

## 2. N1 root cause

The service branch of the log guard (previous revision) checked the **kind** of the row (event name, target state, proposal expired) but not its **content**: `actor_id`, `failure_code`, `correlation_id`, `at` and `from_state` were free, and nothing stopped a second `expire` event. The audit probe wrote an expiry event attributed to an arbitrary person, with a forged failure code and correlation id, dated three days back, claiming a previous state the proposal never had, and wrote a duplicate. The schema holds **no record of the previous state** of a proposal; the only trustworthy evidence is on the proposal itself.

## 3. N1 database enforcement (migration `0100`, working tree)

A service may insert exactly one kind of log row; the trigger `ai.assistant_proposal_event_guard()` and a unique index fix every field:

| Field            | Required                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `event`          | `expire`                                                                                                                                                                 |
| proposal         | in this franchise (the lookup uses the row's tenant, so a forged or foreign tenant finds nothing and is refused), already EXPIRED, `expires_at <= now()` by the database |
| `to_state`       | `EXPIRED`                                                                                                                                                                |
| `from_state`     | derived by the database from the proposal: `PENDING` when `approved_at IS NULL`, else `APPROVED`. Not trusted from the caller                                            |
| `actor_id`       | NULL: no owner, no other person                                                                                                                                          |
| `failure_code`   | NULL                                                                                                                                                                     |
| `correlation_id` | exactly `job:assistant.proposal.expire` (the existing `job:<key>` convention of the scheduler; fixed, not caller-chosen)                                                 |
| `at`             | the database time of the transaction                                                                                                                                     |
| count            | `CREATE UNIQUE INDEX assistant_proposal_event_one_expire ... WHERE event = 'expire'`: one per proposal, for every writer                                                 |

**Why the previous state is trustworthy** (no schema change was needed): the update guard now enforces, for every caller, that `approved_at` is set once and only together with the PENDING-to-APPROVED step, never changed or erased afterwards, and that every APPROVED proposal has it. The application already behaved this way; the database now requires it. **This is a tightening of the owner path too** (the only statements it refuses are ones the application never makes); it is stated because it is a behavioural change beyond the service.

Unchanged: ordinary person events (the application's propose, approve, cancel, supersede, execute events keep the person and the request correlation id and are not subject to the service rules); a service still cannot update or delete log rows (`42501`), cannot insert proposals, and cannot approve, execute, cancel, supersede or reopen. The application sweep now writes its event with an actor of NULL and the job correlation id (`logEvent` got a `service` flag), because the database now requires exactly that.

## 4. N1 test evidence (`tests/integration/m15-assistant-proposal-event-redaction.test.ts`, N1.1 to N1.10, all pass)

Valid expiry event for a pending and for an approved proposal; forged previous state (both directions and five other values); the approval-time invariant that makes it sound (six owner statements); forged actor (the owner, another person); wrong `to_state`, forged and empty failure code, six forged correlation ids (NULL, other job, upper case, trailing space, a request id), four forged timestamps (past, future, one second back, year 2000), another event name; duplicate by the service and by the owner; an open proposal, a live proposal, a closed one, a service of another franchise, a forged tenant in the row, a missing proposal; no update and no delete of log rows; ordinary person flows (propose, approve, execute with a stub port, cancel, supersede) with person and request correlation; the application sweep end to end (pending and approved proposals get the right previous state, the live one gets nothing, a second run adds nothing).

## 5. N2: the approved-contract investigation

- **Decision D-T3b-08** (`decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md`, the session user's statement, "counsel confirmation" stated but no document exists): keep proposals and the log **1 year**, then "erase or strip the personal fields (**name, mobile, village, GSTIN, reference**), keeping **ids, action, amount, hash, state and times**". A representation therefore exists in approved text: it names what to strip and what to keep. It names no representation of the stripped payload beyond that, no period mechanism and no job.
- **SI-04** (audit chain and retention, PD-10): still open in `governance/03-remediation-closure-report.md` and `decisions/README.md`. No retention job exists. Frozen governance files were not edited.
- **Payload shapes** (`modules/ai/src/domain/assistant-proposal.ts`): a customer proposal holds `name, mobile, village?, gstin?` (all personal); a receipt proposal holds `customerId, branchId, modeCode, amount, receiptDate, reference?` (only `reference` is personal; the rest are ids, amount, mode and date, which the text says to keep).
- **Display:** the rows hold names and amounts shown to the person; the application's read function already shows an empty display for a redacted proposal.
- **M16 retention class `IDEMPOTENCY`** holds the stored API answers (which contain personal data); a different table and policy, not touched.
- **Existing redaction code:** none beyond the earlier trigger rule, which accepted **any** replacement values (the defect).

## 6. N2 deterministic redaction design

For **every** caller (owner or service; the earlier rule was only half service-specific), an update that changes `payload`, `display` or `redacted_at` is accepted only if all of this holds: the proposal is closed; its state is unchanged; `redacted_at` goes from NULL to the **database time** (`pg_catalog.now()`); `payload` equals `ai.assistant_proposal_redacted_payload(old payload)`, which is the old object **minus** the keys `name, mobile, village, gstin, reference` (nothing is added or replaced); `display` equals `{}`. A service also needs `version` + 1 and unchanged outcome fields. Everything else is refused with `23000`.

- It **removes** original values; it never writes invented ones. A customer proposal ends with payload `{}` (it held only personal keys); a receipt keeps customer id, branch id, mode, amount, date and loses the reference. No placeholder values were needed, so no schema change.
- One representation; idempotent in effect: the function applied twice gives the same object; a second redaction is refused by the database (already redacted) and is a no-op through the application function `redactClosedAssistantProposal` (returns false, writes nothing).
- Preserved: identity, tenant, actor, action, state, hash, times, `domain_ref`, `failure_code`.
- Refused: invented name, mobile, note, extra keys, a changed amount, a fabricated display (also `{"rows":[]}`, `[]`, JSON null), a future, past or invented timestamp, any partial redaction (six combinations), redaction of an open proposal, a second redaction.
- The retention **period** and **job** are not in the database or the code (no age rule, no scheduler).

## 7. N2 hash and audit interaction

The stored `payload_hash` is left untouched: it is the hash of the **original** payload, kept as evidence of what was proposed. The stripped payload no longer hashes to it (tested: the SQL hash of the stripped payload differs, and the domain integrity check on a redacted record throws `PAYLOAD_CHANGED`), so the pair is not a valid-looking original; `redacted_at` states why. That integrity check is never reached for a redacted proposal, because only **closed** proposals are redacted and a closed proposal cannot be approved or executed (the state check comes first; tested through the application functions: `INVALID_TRANSITION` for approve and execute, and the database refuses every state move including reopening). The hash rule for unredacted proposals is unchanged (the SQL function still equals the application hash, re-tested). A redaction creates **no log row and no audit row**; no personal data is copied anywhere (tested by dumping the proposal, its log and its audit rows before and after: four personal values present before, absent after, row counts unchanged).

## 8. N2 test evidence (N2.1 to N2.11, all pass)

Deterministic redaction by a service and by the owner (customer and receipt shapes); seven invented-value or leftover-value forgeries plus a changed amount; six fabricated displays; five bad timestamps and the database-time success; six partial redactions; repeated redaction through the database and through the application; no approve, execute, cancel, supersede, reopen or payload edit afterwards (database and application); original data absent from proposal, log and audit with unchanged counts; hash behaviour before and after; the SQL function equals the application constant `PERSONAL_PAYLOAD_KEYS` on six awkward payloads (Devanagari, same key in another case, empty), idempotent; franchise and person isolation around redaction.

**Mutation checks** (migration copied first, restored with `cmp`, checksum re-read): removing the actor check, the unique index, the previous-state check, the display rule, the database-time rule, the payload rule, and the approval-time invariant each made the named test fail (1 to 2 tests each); seven of seven caught.

## 9. Retention-policy owner decision status

**Technical enforcement: complete for what the approved text specifies. Policy: not closed.** Still the owner's, with the legal confirmation and independent approvals still absent: (a) the retention **period** (the text says one year; no counsel document exists; the legal basis was read from commentary); (b) the **job** that selects proposals and calls the redaction (not built, nothing scheduled); (c) SI-04 audit retention (PD-10); (d) the stored idempotency answers (class `IDEMPOTENCY`) that hold the same personal data. This work did not decide any of these and did not mark any approved. N2 is therefore **technically closed, not policy-closed**.

## 10. Migration checksum and line endings

`database/migrations/0100_m15_assistant_proposal.sql`: sha256 **`ee03562243e3b0b0ea9b9ec94554fc2bc877d4e54c89e36612ec251751d98b61`**, **23325 bytes**, **0 carriage-return bytes** (read from the bytes; `git ls-files --eol`: `w/lf`, `attr/text eol=lf`). Superseded texts: `f4f8223c…820b` (19030), `45f8b7e8…e3e0` (15422), `e099e22e…5850a` (7494, what the index holds). `0100` is the highest migration; no duplicate numeric prefix.

## 11. Test results (executed 2026-11-26, disposable PostgreSQL 16)

| Check                                                                                                                                                                                                                       | Result                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                                                                                                                                                                                                         | exit 0                                                                                                            |
| `npx eslint . --max-warnings 0`                                                                                                                                                                                             | exit 0                                                                                                            |
| Prettier over `apps/api tests modules packages docs/assistant .env.example`                                                                                                                                                 | my files clean; the same two pre-existing warnings (`observability.controller.ts`, `platform/…/observability.ts`) |
| Unit suite                                                                                                                                                                                                                  | 639 of 639                                                                                                        |
| Related set, 15 files (proposal 7, RLS 7, hardening 8, db-review 10, rollback 1, service-mode 10, **event-redaction 21**, application 10, approval 7, HTTP approval 13, step-up 3, guard, foundation, confirmation, stream) | **120 of 120**                                                                                                    |
| Full integration suite (`npm run test:integration`)                                                                                                                                                                         | 1096 tests, **1093 pass, 3 fail**, runner exit 1                                                                  |
| Reversible mutation checks                                                                                                                                                                                                  | 7 of 7 caught                                                                                                     |

The three failures are the same three as in every earlier run (`alerts over HTTP and the generic CSV export connector …`, `cash outlook: payroll …`, `source files are valid JavaScript …`), shown earlier to fail on an untouched checkout of `ae4c276`; not repeated here. Existing protections re-run and passing inside the 120: actor-level RLS, tenant isolation, the service-mode restrictions, insert validation, canonical hash, pinned `search_path` (seven functions), person-scoped idempotency, the proposal lifecycle, rollback (nine statements) and re-apply. **Not run:** build, browser or end-to-end tests, the Python AI service tests, real Keycloak, load tests, any persistent database, deployment or rollback rehearsal.

Existing tests that encoded the old behaviour were adapted only where the stricter rule demands it (redaction values, the log contract, function, index and rollback-statement counts); the sweep tests already used past-due proposals.

## 12. Remaining findings

Open and unchanged (severities not changed): hash function declared IMMUTABLE but calling the STABLE `to_json`; exotic JSON key order; the controller reads the display before the switch and permission checks; no size limits on payload or display; no backend-pid assertion in the committed test; arbitrary SQL as the application role can set the person or the service context (and, with both set, takes the owner path). New and open: **N3** (name collision with the unmerged branch 92 table). Notes: the actor/service GUC remains a setting, not a credential; the redaction rule fixes the representation, not the period; personal data in stored idempotency answers is outside this redaction.

## 13. Independent review requirements

A database reviewer who did not write the SQL must read the final working-tree text (in particular the update guard's three new rules: approval-time invariant, deterministic redaction, service branches; the event guard; the unique index) and run the suites on a database they created. They should also confirm that the change of the owner path (approval time; redaction values for everyone) is intended.

## 14. Database owner approval requirements

Run the query of package section 11b in every persistent environment (versions of branch 92 and of branch 107 included) and report; confirm numbering `0100` at merge time after a fresh fetch; backup and rehearsed restore; release order (migration, then application, switch OFF); rollback plan (nine statements); lock and statement timeouts; that the migration role is not the application role; the retention decisions of section 9.

## 15. Final migration authorization status

**Not authorized.** Not applied anywhere persistent. Independent database review: ready to be requested, not done. Security approval: pending. Database owner approval: pending. Migration authorization: pending. The package's authorization block is unsigned.

## 16. Git index synchronization procedure (not executed)

The index still holds the first 0099 text (`e099e22e…`), so **the staged state is unsafe to commit**. After the independent reviewer accepts the final working-tree text, a human runs, and checks:

```
git add database/migrations/0100_m15_assistant_proposal.sql
git show :database/migrations/0100_m15_assistant_proposal.sql | sha256sum     # must print ee03562243e3b0b0ea9b9ec94554fc2bc877d4e54c89e36612ec251751d98b61
git diff -- database/migrations/0100_m15_assistant_proposal.sql                # must print nothing
git diff --cached --stat -- database/migrations                                # must not show a 0-line rename; the old 0099 path stays deleted
```

Never `git add -A` or `git add .`: `docs/sales/` and the PyYAML wheel are untracked user files.

## Final verdict

**TECHNICAL FIXES COMPLETE — OWNER POLICY DECISION PENDING.** N1 and N2 are closed technically, in the database, with tests and mutation evidence. They are not policy-closed (retention period, job, SI-04, counsel document), N3 is open, and independent review, security approval, database-owner approval and migration authorization are all still to come. Prompt 03 is not declared complete.
