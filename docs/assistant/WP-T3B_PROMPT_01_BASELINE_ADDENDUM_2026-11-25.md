# WP-T3b Prompt 01: Baseline Addendum (post-cherry-pick evidence, 2026-11-25)

Scope: read-only reconciliation after the cherry-pick. This is the only file created by Prompt 02. The two historical reports (`WP-T3B_PROMPT_01_BASELINE_VERIFICATION.md`, dated 2026-11-20, and `WP-T3B_PROMPT_01_BASELINE_VERIFICATION_2026-11-25.md`, written before the cherry-pick) are **not modified**. No source, seed, test, contract or migration was changed. `ASSISTANT_ALLOW_CHAT_WRITES` was not touched and is set nowhere in the repository (writes OFF). Nothing was committed or pushed.

> **Status update after this addendum was written (added at the commit gate, 2026-11-25; the sections below are the baseline state at `0e554de` and are otherwise unchanged).**
>
> - Commit `f45e71d` added the first application slice (propose, get, cancel in `modules/ai/src/application/assistant-proposals.ts`, 10 integration tests). It closes the application-layer part of **E3** (per-person reads) and **E7** (an expired or superseded open proposal no longer blocks a new one). The SQL of migration 0099 is unchanged, so E3 is still true of the SQL itself: row-level security there is by tenant only. **E12** (retention job) and the expiry sweep are still not built. Item 2 of section H is therefore done; items 1, 3 and 4 are not.
> - The branch is now 4 commits ahead of its base `558f54c` (`b9e3c55`, `4a697f5`, `0e554de`, `f45e71d`). `origin/main` has since moved to `0989da4` (2 commits ahead of `558f54c`, PR #146); the branch has not been rebased, and nothing was pushed.
> - The ACR-017 direction is recorded in the working documents: a dedicated narrow permission for assistant business-write approval, `ai.assistant.use` kept separate. The permission identifier is **not approved** (`ai.assistant.approve` is only a candidate derived from the naming convention). Whether propose, get and cancel need that permission or only the tool permission is **still an open owner question**. No permission seed or frozen catalogue was changed. The comparison in B.4 predates this direction and is kept as the analysis behind it.
> - Corrections made at the gate: two line citations in section C were off (`customer.consent` check is at `crm-admin.controller.ts:166`, the credit-term logic at `:169-176`), and the F8 and H wording above was adjusted. Everything else was re-checked against the repository on 2026-11-25 (125 guarded endpoints in 13 files, 42 cashier-403 lines in 12 files, the role table, `requireFreshAuth` at `http.ts:526-528`, the pinned fail-open test, and a dev password-grant token still without `auth_time`) and found accurate.

Status words as before: VERIFIED, APPROVED (statement by the session user only), PENDING, BLOCKED, UNKNOWN.

## A. Post-cherry-pick facts

| Item                | Finding                                                                                                                                                                                                                                                                                                                 | Status   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Branch and base     | `145-ai-completion-01`, based on `origin/main` `558f54c`; HEAD `0e554de`                                                                                                                                                                                                                                                | VERIFIED |
| Commits on top      | `b9e3c55` (B1 pure domain, cherry-pick of `dbb67e9`), `4a697f5` (docs, ACRs, decisions, migration, cherry-pick of `43814ac`), `0e554de` (rename to 0099, 2026-11-25 report, Prettier on 5 docs)                                                                                                                         | VERIFIED |
| Migration rename    | `0088_m15_assistant_proposal.sql` to `0099_m15_assistant_proposal.sql`, 100% rename, contents unchanged. 0099 was free (highest on `origin/main` is 0098). The existing `0088_m04_...` is untouched. References updated in the migration test comment, ACR-016 and the owner-decision record only                       | VERIFIED |
| Test evidence (run) | typecheck exit 0; eslint on `modules/ai` and the two new test files, 0 warnings; unit suite 639 of 639; T3b domain unit test 18 of 18; migration test 7 of 7 on a throw-away PostgreSQL 16 container (removed afterwards); 113 of 113 for M15, assistant API and RLS-related integration tests. Full `npm test` not run | VERIFIED |
| Prettier            | The 5 WP-T3b docs failed the format check and were reformatted (whitespace and table alignment only). `modules/platform/src/application/observability.ts` also fails Prettier on `origin/main`; not ours, not touched                                                                                                   | VERIFIED |
| CI workflows        | `.github/workflows` is absent on `origin/main` itself; `c97eba2` (CI removal) was not taken; nothing deleted relative to `origin/main`                                                                                                                                                                                  | VERIFIED |
| Frozen baseline     | `docs/assistant/governance` has zero diff against `origin/main`                                                                                                                                                                                                                                                         | VERIFIED |
| Untracked user work | `docs/sales/` and the pyyaml wheel remain untracked and unstaged                                                                                                                                                                                                                                                        | VERIFIED |

Limits of the earlier reports (kept, not edited):

- `..._VERIFICATION.md` (2026-11-20) says "highest migration 0087; 0088 free" and "no owner decisions". Both were overtaken: 0088 was taken by M04 and 0098 is the highest; decisions were recorded on 2026-11-20 later the same day. Its line references drifted.
- `..._VERIFICATION_2026-11-25.md` was written before the cherry-pick. Its statements "the WP-T3b documents are not in HEAD", "0088 collides" and the verdict **BLOCKED — BASELINE NOT VERIFIED** describe the state before commits `b9e3c55`, `4a697f5`, `0e554de`. The baseline gap it names is closed; the approval items in it are still open (below).
- Neither report records a test run for the migration or the domain. Section A above does.

## B. ACR-017 (VF-10) technical analysis

### B.1 What the code says today (packages/authz `ROLE_PERMISSIONS`, mirrored in `modules/identity/src/domain/identity.ts`)

| Role             | holds `ai.assistant.use` | `customer.create` | `receipt.create` | Under D-T3b-01 (tool permission and `ai.assistant.use`) |
| ---------------- | ------------------------ | ----------------- | ---------------- | ------------------------------------------------------- |
| franchise_admin  | yes                      | yes               | yes              | both writes                                             |
| branch_manager   | yes                      | yes               | yes              | both writes                                             |
| accountant       | yes                      | no                | yes              | receipt only                                            |
| cashier          | **no**                   | yes               | yes              | **neither, until granted**                              |
| field_officer    | **no**                   | yes               | no               | **neither, until granted**                              |
| hr_manager       | no                       | no                | no               | none either way                                         |
| auditor          | no                       | no                | no               | none either way                                         |
| inventory_keeper | yes                      | no                | no               | none                                                    |
| purchase_officer | yes                      | no                | no               | none                                                    |

Verified by reading the role map. ACR-017 as written grants `ai.assistant.use` to Cashier, HR Manager, Field Officer and Auditor. **HR Manager and Auditor hold neither write permission**, so for them the grant buys no chat write at all; it only opens reads.

### B.2 What `ai.assistant.use` opens

- It guards **125** endpoints in 13 AI controllers (`ai-actions` 12, `ai-agro` 9, `ai-analytics` 9, `ai-feeds` 12, `ai-forecast` 15, `ai-insights` 10, `ai-marketing` 2, `ai-ocr` 8, `ai-ops` 3, `ai-reports` 16, `ai-staff` 11, `ai-weather` 2, `ai` 16). These cover forecasts, credit-risk, collection plans, cash-flow, supplier-price anomalies, pricing and expiry plans, reports and OCR.
- It also shows the "AI & intelligence" page (`apps/web/src/main.js:61`) and a Home quick action (`pages/home.js:1226`).
- The migration text for the permission (0055) says "see AI forecasts and insights you **may already see**". Whether each of the 125 endpoints re-checks the underlying data permission (for example `customer.view`, `reports.financial`) was **not verified endpoint by endpoint**. UNKNOWN. The M15 tests suggest several do.
- The assistant's own chat endpoints use `identity.session.view`, not this permission; today a cashier can chat, but the AI advice reads the chat tools call return 403 (documented in `assistant-foundation-api.test.ts:213-216`).

### B.3 Test impact of the broad grant (counted by search; the suite was not run with the change)

- `apps/api/test/ai-*-api.test.ts`: 42 assertion lines expect `403` for the cashier token, across 12 files. These would flip to 200 or another status.
- `tests/integration/identity.test.ts:81` pins the exact cashier permission list; `:374` pins the inventory-keeper list.
- `apps/api/test/assistant-foundation-api.test.ts:216` asserts the cashier lacks the permission.
- Tests using `hr_manager`, `field_officer` or `auditor` against AI routes were not individually inspected. The earlier note ("about 20 tests") is not contradicted: that figure counted tests, this one counts assertion lines.
- Existing franchises need a data migration (same pattern as `0055`); roles are per-franchise rows. The earlier `0089` seed attempt was reverted and does not exist.

### B.4 Comparison

| Aspect                                  | 1. Broad grant (ACR-017 as filed)                                                       | 2. Dedicated narrow permission (name to be chosen by the owner)                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Roles gaining new access                | Cashier, HR Manager, Field Officer, Auditor: 125 AI reads each                          | Only roles the owner names; chat writes only                                                                                                   |
| Roles that actually need it for writes  | Cashier, Field Officer (HR Manager, Auditor need nothing)                               | Cashier, Field Officer (others already have a write path)                                                                                      |
| Read exposure                           | Large; Auditor and HR Manager get AI reads with no write benefit                        | None added                                                                                                                                     |
| Least privilege (OWASP LLM06, ASVS 4.1) | Weakest                                                                                 | Strongest                                                                                                                                      |
| Existing tests                          | 42+ assertion lines and 3 permission-list tests change                                  | Permission-list tests change only for roles that receive it; AI read tests unchanged                                                           |
| Frozen contract effect                  | ACR-011 text stays as approved (tool permission and `ai.assistant.use`)                 | **ACR-011, ACR-013 and D-T3b-01 wording change** ("and `ai.assistant.use`" becomes "and the new permission"); needs re-approval of those lines |
| New objects                             | Seed migration for existing franchises                                                  | New permission row, `ROLE_PERMISSIONS` entries, seed migration for existing franchises                                                         |
| Variant                                 | 1b: grant only to Cashier and Field Officer; fewer roles exposed, still opens 125 reads | Clean separation of reading AI advice from doing chat writes                                                                                   |

Technical recommendation (not an approval, and not a decision): option 2, because the grant in option 1 widens read access of two roles that gain nothing from it. It reverses part of an approved decision (D-T3b-01 wording), so it needs the owner. Option 1b is the smallest broad-grant alternative. **BLOCKED — owner decision.**

## C. D-T3b-08 and the customer rules (what is authoritative)

Authoritative rules for creating a customer (read in code, not from the design):

1. Endpoint `POST /customers`, permission `customer.create` (`crm-admin.controller.ts:156`).
2. `consents` field needs the extra permission `customer.consent` (`:166`); not sent by the assistant tool.
3. `creditTermId`, if sent, must be an active term; if absent and the customer has a category, the category default term is applied (`:169-176`). The assistant sends no category, so no term is applied.
4. `parseCustomer` (`modules/customer/src/domain/customer.ts`): name and mobile required; mobile is 10 digits starting 6-9 after removing `+91` and spaces, repeated digits refused; GSTIN must match the pattern, pass the checksum, and its first two digits must match the state code if a state is given; village text up to 80 characters.
5. `checkDuplicates` (`modules/customer/src/application/customers.ts:~180-203`): same mobile is refused (`DUPLICATE_MOBILE`) unless `sharedMobile`; same normalised name in the same village is refused (`DUPLICATE_WARNING`) unless `confirmDuplicate`. D-T3b-07 option (a) sends no override flags, so both refusals stand.
6. Category and village (by id) must exist and be active.

The assistant tool `add_customer` (`apps/web/src/assistant-tools.js:66-82`) sends only name, mobile, optional village and GSTIN. This matches D-T3b-07 (a). VERIFIED. A parity test between the chat path and the controller is recommended by the review and does not exist yet.

D-T3b-08 (one-year retention of proposals):

- Recorded as confirmed by the session user ("counsel ki confirmation: confirm"). **No counsel document is in the repository.** The legal basis cited (DPDP Rules 2025, Rule 8(3), via a commentary) was read as a search summary, not the primary text. UNKNOWN as legal advice.
- Audit retention (SI-04, decision PD-10) is still **open** in `governance/03-remediation-closure-report.md:69` and `04-accepted-risk-register.md` (AC-R3). D-T3b-08 sets a retention for the proposal tables only; it does not settle SI-04, and the general audit rows written by `writeAudit` follow no retention rule.
- The migration supports the strip (`redacted_at`, trigger allowing only that change) but **no job exists** that performs it. PENDING (WP-T3b needs a retention job before any real use).
- Whether a customer created without consents is treated as "no consent" by the messaging features was not verified. UNKNOWN.

This addendum invents no legal or business rule. Counsel confirmation and the SI-04 decision remain the owner's.

## D. U6: `auth_time` and Keycloak

Code (VERIFIED):

- JWT validation `packages/auth/src/jwt.ts`: `jose` `jwtVerify`, issuer, audience, 5 s clock tolerance, remote JWKS; failures reveal no reason.
- `apps/api/src/http.ts:79` copies `auth_time` into the request only when it is a number.
- `requireFreshAuth` (`http.ts:526-528`): default 900 s; **returns without any check when `auth_time` is absent (fails open)**. Its comment says "Keycloak always sends it". Used only in `identity.controller.ts` and `security.controller.ts`.
- Test `apps/api/test/identity-api.test.ts:275` asserts a stale value is refused and "a fresh one **(or none)** is accepted": the fail-open behaviour is pinned by a test.

Configuration (VERIFIED by read-only queries against the **local development** Keycloak 26 container that is running, using the repository's published development defaults): the realm `agro360` has a `basic` client scope with an `auth_time` mapper, and the client `agro360-web` has `basic` among its default scopes; direct (password) grants are enabled for dev. No realm export is committed; `scripts/env/keycloak-bootstrap.ts` does not set `auth_time` itself.

Evidence (VERIFIED, observed once): a token obtained by password grant for the dev user `a.cashier` carried the claims `exp, iat, jti, iss, aud, sub, typ, azp, sid, acr, allowed-origins, realm_access, resource_access, scope, email_verified, branch_scope, roles, name, preferred_username, given_name, family_name, tid, email`. **`auth_time` was absent**, in both the access token and the ID token, although the mapper exists. A plausible cause is that the password grant has no browser login session note to read; that cause was **not verified**. The browser (authorization code) flow, which production uses, was **not tested**, so real production-flow `auth_time` evidence does not exist.

Classification: **U6 stays UNKNOWN for the production flow.** What is now known: (1) the code's comment "Keycloak always sends it" is false for the dev password grant; (2) with the current fail-open rule, such a token would pass any freshness check.

Recommendation (technical, not an approval): receipt writes in chat must **fail closed** when `auth_time` is absent or not numeric, as D-T3b-05 already states. Do not change `requireFreshAuth` for its existing callers (that would change identity and security flows and break the pinned test); add a separate strict check for the assistant. Until a production-flow token is shown to carry `auth_time` (browser login with `max_age`), receipt proposals from any token without it must be refused. The consequence is also that API tests using forged or password-grant tokens need to supply `auth_time` explicitly. Authentication was not weakened.

## E. Migration 0099: independent-review checklist

Read: `database/migrations/0099_m15_assistant_proposal.sql` (not applied by this task; the earlier test run applied it only inside a disposable cluster that was removed).

What the SQL does (VERIFIED by reading): additive; creates `ai.assistant_proposal` (PK tenant and id; CHECKs on origin, action, hash shape, tier, state, `expires_at > created_at`), a partial unique index "one open proposal per person", two more partial indexes, RLS via `shared.apply_tenant_rls`, grants SELECT, INSERT, UPDATE (no DELETE), a BEFORE UPDATE trigger holding the state machine and the redaction rule; and `ai.assistant_proposal_event` (append-only via `shared.deny_mutation`, SELECT and INSERT only). Rollback is a manual comment (two DROP TABLE and one DROP FUNCTION); it was not executed.

Ordering and runner: number 0099 follows 0098; depends on schema `ai` (0055), `platform.tenant`, `shared.apply_tenant_rls`, `shared.deny_mutation`. Applies cleanly after the 98 earlier files in a disposable cluster (7 of 7 tests).

Reviewer checklist (each box is for a person to tick; none is ticked here):

| #   | Check                                                                                                                                                                                                  | Note                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | Additive only: no existing table, function or grant altered                                                                                                                                            | Reading says yes                                                                                                                                              |
| E2  | RLS on both tables; `FORCE` and policy form match the other `ai` tables                                                                                                                                | Uses the shared helper; compare with `0055`                                                                                                                   |
| E3  | **D-T3b-09 says the proposal is readable only by the proposer ("actor check plus RLS"). The SQL gives tenant-level RLS only.** Per-person visibility must come from the application or a second policy | **Gap to decide**                                                                                                                                             |
| E4  | Grants: no DELETE; UPDATE on the whole proposal table is narrowed by the trigger only; confirm no TRUNCATE or other privilege reaches `agro_app` (default privileges)                                  | Check default privileges in earlier migrations                                                                                                                |
| E5  | Trigger: immutable columns list is complete (hash, payload, display, actor, action, branch, expiry, versions, created_at); `payload` and `display` change only when closed and redacting               | Tested; also review `version`, `state`, `domain_ref` freedom                                                                                                  |
| E6  | State graph: PENDING to APPROVED, REJECTED, SUPERSEDED, EXPIRED; APPROVED to EXECUTED, FAILED, REJECTED, SUPERSEDED, EXPIRED; no reopen. Matches design section 6 and the domain code                  | Compare with `assistant-proposal.ts` transition table                                                                                                         |
| E7  | Partial unique index excludes closed states; a stale PENDING row that is not marked EXPIRED blocks the person until expired by the application                                                         | **Operational risk**: needs an expiry sweep or an expire-on-read rule in the API                                                                              |
| E8  | 10-minute lifetime and the 15-minute cap (`approval.ts:38`) are **not enforced by the database** (only `expires_at > created_at`)                                                                      | Enforced by the application per the header comment                                                                                                            |
| E9  | `branch_id`, `target_ref`, `actor_id`, `superseded_by` have no foreign keys                                                                                                                            | Deliberate (cross-module); confirm with the data-ownership rules                                                                                              |
| E10 | Transition log: no personal data; event names are free text (`event` has no CHECK)                                                                                                                     | Consider a CHECK or a closed list                                                                                                                             |
| E11 | Design gaps from the standards review not in the SQL: failed-approve counter (OWASP 2.4) and the "approve with wrong hash" security event (2.6)                                                        | `approve_refused` is a listed event name; the counter is not modelled                                                                                         |
| E12 | Retention: columns exist, **no job** exists; the strip leaves `reference` and other personal fields only if they live in `payload`/`display`                                                           | Confirm no personal data sits in other columns (`target_ref` is an id)                                                                                        |
| E13 | Rollback note is manual and untested; decide whether a down script is required by the migration policy                                                                                                 | D-T3b-11 criteria asked for "a down script that drops only the new objects"                                                                                   |
| E14 | Test coverage (7 tests): open-slot uniqueness, forward-only states, immutability, retention strip, no DELETE and append-only log, cross-franchise RLS, CHECK shapes                                    | **Not covered**: the rollback script, per-actor visibility (E3), expiry behaviour, the trigger on `version`, permissions of other roles (platform, reporting) |
| E15 | Migration approval (D-T3b-11) was given before the SQL existed; written-SQL approval by PR review is still PENDING                                                                                     | Owner or reviewer                                                                                                                                             |
| E16 | Re-run the 7 tests and the migration ordering check on a fresh disposable cluster after any edit                                                                                                       | Done once at 0099 on 2026-11-25                                                                                                                               |

## F. Remaining blockers and owner decisions

| #   | Item                                                                                                                                                                        | Status                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| F1  | ACR-017 / VF-10: choose option 1, 1b or 2 (B.4); option 2 re-opens D-T3b-01, ACR-011, ACR-013 wording                                                                       | BLOCKED, owner          |
| F2  | Owner confirmation of the 2026-11-20 decisions (they are the session user's statements)                                                                                     | PENDING                 |
| F3  | ACR-011 to ACR-017 not applied to the frozen catalogues                                                                                                                     | PENDING, contract owner |
| F4  | U6: no production-flow `auth_time` evidence; dev password-grant token lacks it                                                                                              | UNKNOWN                 |
| F5  | D-T3b-08: no counsel document; SI-04 open; no retention job                                                                                                                 | PENDING / UNKNOWN       |
| F6  | Migration SQL review (E3, E7 to E15)                                                                                                                                        | PENDING                 |
| F7  | Receipt limit unit (INR assumed); permission-cache window (U1); reversal process (U2); live exposure (U5, U7)                                                               | UNKNOWN                 |
| F8  | Local `main` still 84 commits behind `origin/main`; as of the baseline the branch was 3 commits ahead and not pushed (see the status update above: now 4 ahead of its base) | Housekeeping            |

## G. Security risks (summary)

1. Broad grant of `ai.assistant.use` widens read access of four roles, two of which gain no write path.
2. `requireFreshAuth` fails open and is pinned by a test; a strict, separate check is needed for receipts.
3. A stale PENDING proposal blocks its owner until expired by code (E7); no sweep job exists.
4. Per-person visibility (D-T3b-09) is not in the SQL (E3).
5. No retention job; personal data in `payload` and `display` would stay until one exists (E12).
6. The typed-command write block is a browser check that asks the server; the server-side approval WP-T3b is what closes it.

## H. Exact next implementation package (as of baseline `0e554de`; slice 1 is now done, see the status update)

Not yet startable as a whole. The ordered path:

1. Owner decides F1 (and confirms F2). Until then do not touch seeds or tests.
2. **WP-T3b-A+D, first slice, needing neither F1 nor F4 to start**: the database port and application functions for `propose`, `cancel`, `get` on `ai.assistant_proposal`, using the 0099 tables, the B1 domain and a per-actor read rule (closes E3 in code), with API-level tests; no endpoint enabled, no permission change, switch off.
3. Then the approve and execute endpoints, after F1 (the permission to check) and after the strict `auth_time` check for receipts is designed (F4).
4. The retention job and the expiry sweep before any tenant is enabled (D-T3b-10, gates W1 to W7).

`ASSISTANT_ALLOW_CHAT_WRITES` stays unset throughout.
