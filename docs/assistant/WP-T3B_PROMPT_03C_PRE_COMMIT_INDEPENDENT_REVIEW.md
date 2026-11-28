# WP-T3b Prompt 03C: Pre-Commit Independent Review Readiness Audit (2026-11-25)

**This report is not an approval and not an authorization.** It was written by the same assistant that wrote the code it audits, so it is a second look with fresh evidence, not an independent human review. No human reviewer, security approver or database owner has signed anything. Nothing was committed, staged, unstaged, reset, stashed, fetched, applied or deployed during this audit. The only file created is this report; the only other writes were to a throw-away PostgreSQL container (removed) and to a probe script kept outside the repository.

## 1. Executive verdict

**REVIEW BLOCKED — TECHNICAL FINDINGS**

The design holds up: tenant and person isolation, fail-closed behaviour, the insert guard, the pinned search_path and the idempotency scoping all behaved as claimed when re-tested. But this audit found defects that should be fixed **before** an independent reviewer spends time on the file, because two of them change the migration (and so its checksum) and one is a commit hazard:

| Blocking                                                                                                                                                          | Why                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **F1.** The staged rename holds the **superseded** migration text; the hardened text is only in the working tree                                                  | A plain `git commit` would commit the old, un-hardened SQL under the name `0100` |
| **F2.** The migration and the package say a service mode may do "exactly" two things to someone else's proposal; a probe shows it can also write outcome columns  | A security claim that is stronger than the code. Fixing it changes the migration |
| **F3.** Package section 11 says the application must be released together with the migration because old code "would see no rows"; no old code reads these tables | A wrong rollout statement that a reviewer would rely on                          |

Nothing found is critical or high. Everything else is Low or Informational (section 9). After F1 to F3 are fixed, the status should be re-assessed; this report does not claim the files are ready as they stand.

## 2. Git integrity and exact change inventory

Branch `145-ai-completion-01`, HEAD `ae4c276`. `docs/sales/` (two files) and `pyyaml-6.0.4-cp312-cp312-win_amd64.whl` are untracked and untouched.

**Staged (1):** `R100 database/migrations/0099_m15_assistant_proposal.sql -> database/migrations/0100_m15_assistant_proposal.sql`. 100% similarity: the index holds the old text (sha256 `e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a`, identical to the committed 0099 blob).

**Unstaged, tracked (14):** `.env.example`; `apps/api/src/app.ts`, `assistant-core.ts`, `assistant-orchestrator.ts`, `config.ts`, `http.ts`; `apps/api/test/assistant-harness.ts`, `assistant-writes-guard-api.test.ts`; **`database/migrations/0100_m15_assistant_proposal.sql` (+90 / -5 against the staged text: this is the hardening)**; the ACR file and the decisions file under `docs/assistant/`; `modules/ai/src/application/assistant-proposals.ts`; `tests/integration/m15-assistant-proposal-app.test.ts`, `m15-assistant-proposal.test.ts`.

**Untracked, new (11 of ours):** `apps/api/src/ai-assistant-writes.controller.ts`; `apps/api/test/assistant-stepup.test.ts`, `assistant-writes-approval-api.test.ts`; `docs/assistant/WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md`, `WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md`; `tests/integration/m15-assistant-approval.test.ts`, `-proposal-db-review`, `-proposal-hardening`, `-proposal-rls`, `-proposal-rollback`; plus this report.

**Which slice owns what.** Earlier slices (approval and execute, strict step-up, API controller, capabilities, config, `AI_WRITES_DISABLED` mapping, the F1 scope fix of the previous review): `assistant-proposals.ts` (approve, execute, sweep), `ai-assistant-writes.controller.ts`, `http.ts`, `app.ts`, `config.ts`, `assistant-core.ts`, `assistant-orchestrator.ts`, `.env.example`, the harness, the guard test, the approval and API tests, the register and the ACR and decisions additions. R-A, R-N, R-D of this round: the migration, `bindActor` and `bindService` in `assistant-proposals.ts`, the rewritten `m15-assistant-proposal.test.ts`, the two new test files `-rls` and `-hardening`, the rewritten db-review and rollback tests, the package. Nothing outside WP-T3b and the AI module was touched. No existing user change was overwritten: every tracked file's diff is additive or an intended rewrite of a file this work created.

**Line endings.** `git ls-files --eol` shows the migration `i/lf w/lf` with `eol=lf` forced by `.gitattributes`; the working file has 0 carriage-return bytes. `.env.example` is CRLF in the working tree (git will normalise it, as git warns); it was CRLF before.

**Switch.** `ASSISTANT_ALLOW_CHAT_WRITES` appears only as a commented example in `.env.example`; nothing sets it.

## 3. R-A: actor-level isolation (independent inspection)

Read from the current SQL and re-tested against a fresh database:

- **Policies (7 in total):** tenant policy `tenant_isolation` (PERMISSIVE, ALL, USING and WITH CHECK on `tenant_id = shared.current_tenant()`) on both tables, unchanged. RESTRICTIVE: `actor_select`, `actor_insert`, `actor_update` on the proposal table; `actor_select`, `actor_insert` on the log. All apply to PUBLIC (`polroles = {0}`), so they bind `agro_app`. RLS is enabled and forced on both tables. No DELETE policy; DELETE, TRUNCATE, REFERENCES and TRIGGER are not granted.
- **Interaction:** restrictive policies are ANDed with the permissive tenant policy, so a row needs both the right franchise and the right person (tested: another franchise with the same person id sees nothing).
- **SELECT, INSERT, UPDATE:** SELECT and UPDATE need `actor_id = ai.assistant_proposal_actor()` or a service mode; INSERT needs `actor_id = ai.assistant_proposal_actor()` (no service insert); the log follows visibility of its proposal through a subquery that runs under the proposal's own policies. Row locks (`FOR UPDATE`, `SKIP LOCKED`) also need the UPDATE policy: a colleague cannot lock another's row (tested).
- **Fail closed:** `ai.assistant_proposal_actor()` returns a uuid only for a well-formed setting, otherwise NULL, and `actor_id = NULL` is never true. Tested with nothing set, empty, `not-a-uuid`, an injection string, a truncated and a malformed uuid. A capital-letter uuid is the same person (uuid comparison).
- **Binding and pooling.** `bindActor` runs `set_config('app.actor_id', <actor>, true)`: transaction-local by construction; `withTenant` always opens `BEGIN` first. **Independent check in this audit:** 16 consecutive transactions (alternating bound and unbound) ran on **one** backend process (pid 107); no unbound transaction ever saw a leftover person. (The earlier committed test does not assert the backend pid, so by itself it does not prove that a connection was reused; this probe does.)
- **Service mode.** `bindService` clears the person and sets `sweep` or `retention`; any other word is not a service. Probe: a service cannot approve (`23000`), cannot insert (`42501`, tested earlier), cannot delete. **But see F2: it can write outcome columns while expiring.**
- **Bypass possibilities, ordinary access versus arbitrary SQL.**
  - _Ordinary application access_ (the functions, the controller, other code that forgets a filter, a future report that reads these tables): protected. Removing the application's own person filter changed nothing in the earlier mutation run, because the database held. Forgetting to bind shows as an empty result, not as a leak.
  - _Arbitrary SQL as `agro_app`_ (an injection flaw, a compromised service, a script): **not protected.** The code can set `app.actor_id` to any person and `app.assistant_service` to `sweep` (tested: `spoof` returned the owner's row; probe P2: an owner can set a proposal to EXECUTED with an invented `domain_ref`). A GUC is not a credential. Only a separate database role per person could prevent this; it is not proposed. The `agro_app` role is not a superuser, has no BYPASSRLS, and does not own the tables (owner is `postgres`, the migration role), so it cannot disable RLS or triggers (verified in the catalog).
  - `agro_relay` has BYPASSRLS (it exists for the outbox). It has no privilege on these tables (checked with `has_table_privilege`, SELECT, INSERT, UPDATE, DELETE, TRUNCATE).

## 4. R-N: renumbering

- Local directory: `0098_tax_gst_calculator_permission.sql`, then `0100_m15_assistant_proposal.sql`; no duplicate numeric prefix; no `0088_m15`, no `0099_m15`. `origin/main` (as of the last fetch, 2026-11-25 22:13 +0530) ends at `0099_identity_username_rule.sql` and has no `0100`; no other remote branch checked had one. This audit did not fetch, so a newer remote state is not excluded.
- The runner sorts by full filename: `0099_identity...` runs before `0100_m15...`; the version key is the whole filename; the checksum is the sha256 of the bytes (tested: the recorded checksum equals the working file's, and it is the last migration applied).
- **Not found, so not claimed:** any other reference to `0099_m15` in code or tests (grep clean); historical reports and the previous package text keep the old numbers by design.
- Process hazard: **F1.**

## 5. R-D: migration hardening (inspection plus probes)

- **Insert guard:** refuses any state but PENDING, version other than 1, any outcome field, a payload that is not an object of text values, an empty payload, a hash that is not the payload hash, a display outside 1 to 12 rows, a receipt whose customer or branch column differs from the payload or is missing, a new customer with a target or branch. NULL traps: I read every `IF` for a three-valued-logic hole. The display check uses `IS NOT TRUE` (the first draft had the hole; the test caught it). The receipt and customer checks use `IS DISTINCT FROM`. The state, version and outcome checks use `NOT NULL` columns or `IS NOT NULL`. I found no remaining hole.
- **Lifetime CHECK** `expires_at <= created_at + interval '15 minutes'`: correct and minutes-only (no timezone-dependent interval units).
- **Hash equivalence.** `ai.assistant_proposal_hash` reproduces `canonicalJson` plus sha256 for objects of text values. Eight awkward samples agree (tested). **Probe P7 found a divergence:** for keys whose UTF-16 order differs from byte order (a supplementary-plane key against a private-use BMP key) the SQL hash differs from the JavaScript hash. The application's closed schema only produces ASCII keys, and the database fails closed (it rejects such a row), so this cannot cause a wrong accept, but the comment "computed exactly as the application does" is stronger than the truth (**F5**).
- **Volatility:** the hash function is declared IMMUTABLE but calls `to_json`, which PostgreSQL marks STABLE (probe P3). Harmless today (no index or generated column uses it) but mislabelled (**F4**).
- **search_path and qualification:** all five functions carry `search_path=pg_catalog, pg_temp` (catalog), none is SECURITY DEFINER, built-in names are `pg_catalog.`-qualified, `ai.` objects are schema-qualified; a hostile-path test passed. One thing remains unqualified by design: the operators and `COLLATE "C"`, which resolve in `pg_catalog`.
- **Triggers:** update guard semantics preserved (re-read against the previous text). **Service branch overstated: F2.**
- **Indexes, constraints, privileges, RLS:** match the package (23 columns, 7 CHECKs, 2 PKs, 3 FKs, 6 indexes, 3 triggers, 5 functions, 7 policies); privileges as in section 3.
- **Size:** probe P4: a two-megabyte name was accepted for a bound person; the database has no length limit on `payload` or `display` text (the application bounds fields; **F7**).
- **Rollback and re-apply:** the seven statements in the file's rollback note are the right set and order; tested with data present (functions also removed, audit rows kept) and re-applied. Not re-run in this audit beyond the related suite that contains the test.

## 6. F1 idempotency (person-scoped keys)

Read `ai-assistant-writes.controller.ts`: every `this.write(...)` call uses `this.scope(req, 'ai.assistant.<op>')` which builds `ai.assistant.<op>:<req.subject.userId>`; `userId` comes from the verified token (the same subject that becomes `actor_id`). The kernel keys a stored answer by (franchise, scope, key), so a colleague's identical key lands in a different record. Re-run now (part of the 89): same person and same request replays (header `Idempotent-Replay: true`, one proposal); same key with another request by the same person is `IDEMPOTENCY_KEY_REUSED` (422); another person with the same key and request gets a new proposal; another person's conflicting request is judged only against their own history; a colleague repeating the owner's execute key gets 404; every stored scope of the feature names a person. Franchise isolation of stored answers is the existing RLS on `shared.idempotency_record` (not changed). **Residual:** the stored answers contain personal data (a customer's name and mobile in `display` and `verification.record`) and live under the M16 retention class `IDEMPOTENCY`; its policy value and whether it is scheduled were not verified.

## 7. Deployment and rollback assessment (reasoned from code and catalog; nothing executed)

- **What touches the new tables:** only `modules/ai/src/application/assistant-proposals.ts` (grep over `apps`, `modules`, `packages`, `scripts`). No existing release contains code that reads or writes them.
- **Old application instances against the migrated database:** unaffected. They never reference these tables, and the migration is additive (no lock on an existing table, no change of an existing object).
- **New application against a database without the migration:** the switch is OFF by default, so propose, approve and execute refuse before touching the database (for a receipt the controller reads the customer and branch first, see F6). `get`, `cancel` and `capabilities` differ: get and cancel run a query on the missing table and fail with a database error (reachable only by a holder of `ai.assistant.use`). Therefore the order is: **migration first, then the application.**
- **Rolling deployment:** after the migration, old and new instances can run side by side with no incompatibility. **An atomic release is not technically required. The statement in the package (section 11) that old code "would see no rows" is wrong (F3):** old code never reads these tables. What should be said instead: release in the order migration then application, and keep the switch OFF until the browser change exists.
- **Rollback order:** keep or turn the switch OFF; roll the application back (or leave it: it is inert with the switch off); then run the seven statements. Rolling the database back while the new application still runs makes get and cancel fail with database errors. Proposal rows and the log are lost; audit rows (`shared.audit_event`) and any business record already created stay; `domain_ref` pointers are lost.
- **Backup and recovery:** a verified backup or snapshot immediately before the application, a rehearsed restore on a copy, the runner as the only way in, a named person who may decide to roll back (unchanged from the package). The runner wraps each file in one transaction (`packages/db/src/index.ts`), so a failure inside the file leaves nothing behind.
- **Checksum risk:** an applied file must never change (the runner refuses it). The checksum changes if F2 or F4 or F5 are fixed, which is only safe because nothing persistent has applied this file (not verifiable from the repository).

## 8. Test evidence classification

**Independently verified in this audit (executed now, results seen):**

- `npm run typecheck`: exit 0. `npx eslint . --max-warnings 0`: exit 0.
- Unit suite: 639 of 639.
- Related set on a fresh disposable PostgreSQL 16, 13 files: **89 of 89** (proposal 7, RLS 7, hardening 8, db-review 10, rollback 1, application 10, approval 7, HTTP approval 13, step-up 3, and the guard, foundation, confirmation and stream suites).
- Probe results P1 to P7 (section 5 and the findings).
- Git inventory, staged-versus-working migration texts and their checksums (staged `e099e22e…5850a`, working `45f8b7e8…e3e0`, LF only), catalog facts, the controller call order.

**Reported, checked against retained output, not re-run:**

- Full integration run: the retained log shows `tests 1065, pass 1062, fail 3, EXIT 1`; the three failures are `alerts over HTTP and the generic CSV export connector`, `cash outlook: payroll …`, `source files are valid JavaScript …`. The log predates comment-only edits (header comments in four files). That the same three fail on an untouched checkout of `ae4c276` was shown in an earlier session step with a temporary worktree; it was not repeated here (a worktree would write to `.git`).
- Mutation checks (drop the person SELECT policy; drop the hash check; unpin a search_path; forget to bind; remove the application filter): reported from the earlier run. Re-running them needs temporary edits of source files, which this read-only audit may not do.

**Not run:** a production build; browser and end-to-end tests; the Python AI service tests; any test against a real Keycloak; load or performance tests (no performance claim exists); other PostgreSQL versions; a rehearsal of deployment, rolling release, backup restore or rollback on a persistent database; the migration through `npm run db:migrate` against a non-disposable database (forbidden).

## 9. Findings

| #   | Severity                         | Finding                                                                                                                                                                                                                                              | Evidence                                                                                                                                                   | Remediation                                                                                                                                                                                                                                          |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Medium (process, blocking)       | The index holds the old migration text under the new name; the hardened text is unstaged                                                                                                                                                             | `git diff --cached`: R100 with blob sha `e099e22e…`; `git diff --stat` of the file: +90 / -5                                                               | Whoever commits must `git add` the migration after the review of its final text, and check `git diff --cached` shows the intended checksum. Not done here (read-only)                                                                                |
| F2  | Medium (blocking)                | A service mode, expiring another person's proposal, can also set `domain_ref`, `failure_code`, `superseded_by`, `executed_at`, `approved_at` and `version` in the same statement; the SQL comment and the package say it may do "exactly two things" | Probe P1: `UPDATE … SET state='EXPIRED', domain_ref='FAKE-REF', failure_code='X', executed_at=now(), version=99` returned OK and the row kept those values | In the update guard's service branch require the outcome columns and `version` to equal their old values (version may advance by 1) when the state changes to EXPIRED; add a test for it; correct the comment and the package. Changes the migration |
| F3  | Medium (blocking, documentation) | Package section 11: "the application must be deployed in the same release as the migration, because the new policies make the old application code see no rows". No old code reads these tables                                                      | grep: only `assistant-proposals.ts` references the tables                                                                                                  | Replace by the order in section 7 of this report; atomic release is not required                                                                                                                                                                     |
| F4  | Low                              | `ai.assistant_proposal_hash` is IMMUTABLE but calls the STABLE `to_json`                                                                                                                                                                             | Probe P3: `to_json` is `s`; our function is `i`                                                                                                            | Declare it STABLE (changes the migration; do it together with F2)                                                                                                                                                                                    |
| F5  | Low                              | SQL and JavaScript order keys differently for exotic keys (UTF-16 order versus byte order); the comment says "exactly as the application does"                                                                                                       | Probe P7: hashes differ for `{ "～full", "\u{1F600}smile" }`                                                                                               | Correct the comment ("equal for ASCII and BMP keys; otherwise the row is refused"); optionally add a CHECK that all payload keys are ASCII. The database fails closed, so this cannot let a bad row in                                               |
| F6  | Low                              | The controller builds the display (reads the customer and the branch) **before** the switch and the permission checks of `proposeAssistantWrite`                                                                                                     | controller line 166 versus `assistant-proposals.ts` lines 225 and the domain checks                                                                        | Check the switch and `assertMayUse` first, then read. Not exploitable today: the three roles that pass the checks (franchise admin, branch manager, accountant) all hold `customer.view`; the leak would be an error-code difference (existence)     |
| F7  | Low                              | No database limit on payload or display size; a two-megabyte text was accepted                                                                                                                                                                       | Probe P4                                                                                                                                                   | Optional CHECK on `pg_column_size` or on lengths; the application already bounds the fields                                                                                                                                                          |
| F8  | Info                             | The committed test "connection reuse" does not assert the backend pid, so by itself it does not prove that a connection was reused                                                                                                                   | grep: no `pg_backend_pid` in the RLS test; probe P5 shows one pid across 16 transactions                                                                   | Add `pg_backend_pid()` to the test                                                                                                                                                                                                                   |
| F9  | Info (residual, known)           | Arbitrary SQL as the application role can choose a person, enter service mode, and mark a proposal EXECUTED with an invented reference                                                                                                               | tests `spoof` and probe P2                                                                                                                                 | Accept explicitly (security approver) or move to a separate database role per person (not proposed)                                                                                                                                                  |
| F10 | Info                             | The display rows' content is checked for count only; the database does not tie it to the payload                                                                                                                                                     | insert guard text; db-review test                                                                                                                          | Accepted; the API builds the rows from the system of record                                                                                                                                                                                          |
| F11 | Info                             | No lock or statement timeout is configured in the code for the advisory lock and row locks (role or database defaults were not checked); no retention job; idempotency answers hold personal data                                                    | grep of `lock_timeout` and `statement_timeout`                                                                                                             | Owner and database owner decision (SI-04)                                                                                                                                                                                                            |

## 10. Independent reviewer checklist (to be ticked by a human who did not write the SQL)

- [ ] Read `0100_m15_assistant_proposal.sql` in full, in its final text after F1 to F5 are dealt with, and recompute its sha256 from the file in the commit, not from the working tree.
- [ ] Confirm the three tenant policies are untouched and the five restrictive policies read as in section 3.
- [ ] Walk every `IF` of both guards for NULL behaviour and the service branch for what it can write (F2).
- [ ] Confirm the hash function's behaviour for the payload shapes `normalisePayload` can produce (ASCII keys, text values) and accept or reject the limitation of F5.
- [ ] Run the related suites yourself on a database you created, and one mutation of your choice.
- [ ] Confirm `agro_app` is neither owner nor superuser nor BYPASSRLS in the target environment (not only in the test cluster).
- [ ] Read `ai-assistant-writes.controller.ts` `scope()` and every call of `this.write`.
- [ ] Decide on F6 to F11.

## 11. Database owner approval checklist

- [ ] The migration number `0100` is the next free number on the real main line at merge time (re-fetch; the remote may have moved).
- [ ] Backup or snapshot procedure and a rehearsed restore are in place for the target.
- [ ] Order of release: migration first, then the application; the switch stays OFF.
- [ ] Rollback plan and the person who may call it are named.
- [ ] Lock and statement timeouts of the application role are known.
- [ ] Retention of the new tables and of stored idempotency answers is decided (SI-04).
- [ ] The migration role is not the application role in the target.

## 12. Security approver checklist

- [ ] Accept or reject residual risk F9 (GUC-based person isolation and service mode; arbitrary SQL as the application role).
- [ ] Accept the service mode's capabilities after F2 is fixed (read the franchise's proposals; expire; redact closed ones).
- [ ] Confirm no permission, role grant or seed changed (this work changed none; permission policy: `ai.assistant.use` plus the tool permission).
- [ ] Confirm chat writes stay OFF and that the browser path does not yet use these tables.
- [ ] Review the strict step-up and the production `auth_time` evidence (still open, R10 of the register).
- [ ] Review F6 (order of checks in the controller).

## 13. Final migration authorization checklist (all unticked; none is ticked by this report)

- [ ] Independent review done, findings F1 to F5 closed or accepted in writing.
- [ ] Security approval recorded.
- [ ] Database owner approval recorded.
- [ ] Checksum of the committed file recorded in the authorization block.
- [ ] Target database, backup identifier and time recorded.
- [ ] Authorization block of `WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md` signed by the approver.
- [ ] Applied only through `npm run db:migrate` or the release pipeline, by a named person.

## 14. Statement

This report is **not an approval and not an authorization** of the migration, of the code or of any release. It does not declare Prompt 03 complete. It records what a second, read-only look found and what evidence stands behind each claim.
