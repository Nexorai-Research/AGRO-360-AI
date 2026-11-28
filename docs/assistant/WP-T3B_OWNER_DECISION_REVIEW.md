# WP-T3b: Owner Decision Review (D-T3b-01 to D-T3b-11)

Date of inspection: 2026-11-19. Scope: AGRO 360 AI. Mode: read-only. This is the only file created by this work. No source, migration, contract, seed or configuration was changed, and production chat writes were not enabled.

Reads with: `WP-T3B_SERVER_SIDE_APPROVAL_DESIGN.md` (design) and `WP-T3B_IMPLEMENTATION_KICKOFF.md` (kickoff).

Tags: **VERIFIED** (read in this inspection, file and line given), **RECORDED** (stated in a repository document, not re-checked), **UNKNOWN** (the repository cannot answer), **RECOMMENDATION** (my proposal; **not** an owner decision).

**Approval rule for this document.** Every "Owner approval" field is `PENDING`. A recommendation here is not an approval, and nothing here was approved on anyone's behalf. This review is an engineering review; it is **not** an independent Security Lead review, and no Security Lead confirmation is claimed or implied.

## 1. Verdict

**READY FOR OWNER DECISIONS.**

Meaning and limits. The facts the owner needs for all eleven decisions are now verified or marked UNKNOWN with the consequence stated. This is a verdict on the decision package, not on implementation: implementation stays blocked until the owner answers the decisions and the migration is approved separately. Evidence that is still incomplete (section 3) does not stop the owner from deciding, but two decisions (D-T3b-05 step-up, D-T3b-07 customer rules) must be answered **conditionally** because of it; the conditions are written into those decisions.

## 2. Corrections to earlier documents

| #   | Item                                                                    | Earlier statement                                         | Verified now                                                                                                                                                                                                                                                                                                                                                                                                   | Where it matters                           |
| --- | ----------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| X1  | Migration 0078 (design lines 17, 37, 234, 365, 377)                     | "latest is 0077; next free is 0078"                       | `database/migrations/0078_m14_communications.sql` and `0079_m09_promise_installments.sql` exist. The highest number on `main` and on `origin/main` is `0087_m03_warehouse_kinds_more.sql`. The other remote branches whose trees I read end at 0087 or lower; none was above 0087. **0088 is provisional**: it is "the highest seen plus one" today and must be re-checked on the day the migration is written | D-T3b-02, D-T3b-08, D-T3b-11, design 8, 14 |
| X2  | Roles lacking `ai.assistant.use` (kickoff, D-T3b-01; design 7.2 item 2) | "cashier, field_officer, hr_manager"                      | **Four** roles lack it: Cashier, HR Manager, Field Officer **and Auditor** (VF-10 text in `closure/OWNER_DECISION_REGISTER.md` lines 81-85; role keys in `modules/identity/src/domain/identity.ts`: only franchise_admin `:46`, branch_manager `:282`, inventory_keeper `:412`, purchase_officer `:452`, accountant `:485` hold it)                                                                            | D-T3b-01                                   |
| X3  | API-D3 path                                                             | design uses `POST /assistant/proposals/:id/approve`       | Frozen API-D3 names the chat path `POST /assistant/proposals/{id}/approval` (`contracts/05-api-contract-catalogue.md:482-505`, row 4). The design's `/approve` differs from the contract in the path as well as the body                                                                                                                                                                                       | D-T3b-06, D-T3b-11                         |
| X4  | API-D3 authorization (kickoff)                                          | "API-D3 names permission `ai.recommendation.decide`" only | Row 8 reads "`ai.recommendation.decide` [V]; tool permissions". The `[V]` mark belongs to the registry flow; the chat variant is "PROPOSED" (row "Status"). So the frozen contract for chat requires **both** `ai.recommendation.decide` and the tool permissions                                                                                                                                              | D-T3b-01                                   |
| X5  | Error-map line numbers (kickoff)                                        | `AI_APPROVAL_INVALID` at `http.ts:409`/`:411`             | `AI_TOOL_DENIED` `:409` (403), `AI_ARGS_INVALID` `:410` (400), `AI_APPROVAL_INVALID` `:411` (409), `PAYLOAD_CHANGED` `:414` (409), `INVALID_TRANSITION` `:153` (409), `FRESH_AUTH_REQUIRED` `:141` (403), `FORBIDDEN` `:139` (403), `AI_DISABLED` `:406` (503), `AI_QUOTA_EXCEEDED` `:407` (429)                                                                                                               | D-T3b-11                                   |
| X6  | Design "not on main" (design line 7)                                    | guard "not on main"                                       | On `main` since `f84f3e0` (see section 3)                                                                                                                                                                                                                                                                                                                                                                      | none now                                   |

## 3. Baseline: PR #104, CI and deployment (updated 2026-11-20 with `gh`)

| Item                         | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Status                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| PR #104 merged               | Merge commit `f84f3e037d4a67d352ea209605d369e4c3cd60cb` ("Merge pull request #104 …/feat/assistant-chat-writes-guard") is an ancestor of `main`, `HEAD` and `origin/main` (`git merge-base --is-ancestor`)                                                                                                                                                                                                                                                                | VERIFIED                                                                                                                |
| Guard on `main`              | `apps/api/src/config.ts:51-52` (`allowWrites = env.ASSISTANT_ALLOW_CHAT_WRITES === 'true'`); `apps/api/src/assistant.controller.ts:31` (`GET assistant/capabilities`)                                                                                                                                                                                                                                                                                                     | VERIFIED                                                                                                                |
| Switch off by default        | Only the exact string `true` turns it on; `.env.example:38` has it as a comment; no hit in `.github/` or deploy files                                                                                                                                                                                                                                                                                                                                                     | VERIFIED in code. The value in any deployed environment: UNKNOWN                                                        |
| Post-merge CI of #104        | `gh` run 44554624099 (post-merge-tests, head `f84f3e0`, 2026-11-19 15:25 UTC): all 8 jobs `success` (Unit node, Unit AI service, Integration shards 1/3, 2/3, 3/3, End-to-end live stack, Gate, Notify). Read directly with `gh run view` on 2026-11-20                                                                                                                                                                                                                   | **VERIFIED** (job counts such as 299/324/339 passed were not re-read; only job conclusions)                             |
| `gh` PR #104                 | `gh pr view 104`: state MERGED, mergedAt 2026-11-19T15:25:27Z, merge commit `f84f3e037d4a67d352ea209605d369e4c3cd60cb`                                                                                                                                                                                                                                                                                                                                                    | **VERIFIED**                                                                                                            |
| CI after later merges        | post-merge-tests on `main`: #106 (`4252b5b`) run 44569740612 success (all 8 jobs); #108 (`ad21616`) run 44579116531 success; #109 (`94a0617`, current `origin/main`) run 44582835683 success (all 8 jobs). Earlier failures were Integration shards on #101 (run 44517801497, fixed by #102, run 44523331519 success), #98 (run 44559345101) and #103 (run 44559541133); #106 then went green. The #104 run itself was green                                              | **VERIFIED**                                                                                                            |
| Deployment of the guard      | `deploy` run 44583536707 on `94a0617` (which contains `f84f3e0`; `git merge-base --is-ancestor` true) finished `success` at 2026-11-19 18:02 UTC, after post-merge-tests passed. An earlier deploy run 44579898657 on `ad21616` failed at "caddy reload", rolled back and kept the legacy slot serving (fixed by #109). Target: the EC2 **test** server (`deploy.yml`). I did not log in to the server, so what is actually running there is inferred from the run result | **VERIFIED that the deploy workflow succeeded with the guard in the commit; running state on the server not inspected** |
| Deployed value of the switch | `infra/aws/compose.yml` passes only PUBLIC_URL, OIDC and Keycloak variables to the app containers (the `x-app` environment block); `ASSISTANT_ALLOW_CHAT_WRITES` is not in it, nor in `deploy.yml` or `deploy.sh`. The server's `.env` is used by `deploy.sh` for compose substitution and was not read. So the deployed API gets the default (off) unless the server's compose differs from the repository                                                               | **VERIFIED in repository config (off); the live container environment not inspected**                                   |
| G22                          | Checklist: "MET on the gate's blocking limb"; explicitly not approval of writes and not final acceptance                                                                                                                                                                                                                                                                                                                                                                  | RECORDED                                                                                                                |
| Working tree                 | Uncommitted before this work: checklist 17 (G22 row) modified; design and kickoff files not committed                                                                                                                                                                                                                                                                                                                                                                     | VERIFIED                                                                                                                |

## 4. Investigations the owner asked for

### 4.1 U3: customer consent and credit rules (resolved: rules exist and differ from what the assistant sends)

Verified in `apps/api/src/crm-admin.controller.ts:156-190` (`postCustomer`) and `modules/customer/src/application/customers.ts`:

- `customer.create` is the endpoint permission (`:156`). Recording **consents** additionally needs `customer.consent` (`:169`); without a consents field that permission is not checked.
- `createCustomer(tx, rest)` (`customers.ts:203`) runs duplicate detection first (`checkDuplicates`, `:180-200`): `DUPLICATE_MOBILE` refuses when another non-shared customer has the same mobile unless `sharedMobile=true`; `DUPLICATE_WARNING` refuses a same-name customer in the same village unless `confirmDuplicate=true`.
- After creation the controller assigns a credit term: the given `creditTermId`, otherwise the category's `default_term_id` **if the customer has a category** (`crm-admin.controller.ts:172-186`); an explicit term must be ACTIVE.
- The assistant tool `add_customer` sends only `name`, `mobile`, optional `village` and `gstin`, no category, consents, term or duplicate flags (`apps/web/src/assistant-tools.js:66-82`).

Consequences. (1) A customer created with these four fields has no category, so no default credit term is applied by the controller today: option (a) of D-T3b-07 would behave the same as the screen for this input. (2) A duplicate mobile or village-name match makes the write fail with `DUPLICATE_MOBILE` or `DUPLICATE_WARNING`; the browser tool does not offer the override flags, so the assistant cannot create a family-phone customer. (3) Consents cannot be recorded by the assistant, which is the safe direction. UNKNOWN: whether the owner wants the assistant to be able to set a category or a term (that would need option (b) or an extended port).

### 4.2 U4: receipt branch and shift source (resolved)

- **Branch**: the proposal's branch comes from the client today. `record_payment` takes `branches[0]` of the active branches returned by `GET /branches` (`apps/web/src/assistant-tools.js`, `record_payment`, lines 83-111). The server then requires it: `createReceipt` throws `notFound('branch')` when the person's branch scope is non-empty and does not contain the branch (`modules/credit/src/application/credit.ts:542-544`), and checks the branch is active (`:545`). Whether `GET /branches` already filters by the person's branch scope was not verified. "First active branch" is a rule chosen by the browser, not by the server.
- **Shift**: `postReceipt` (`apps/api/src/sales.controller.ts:459-466`) looks up the open shift only when the body has a string `branchId`, using `openShiftOf(tx, actorId, branchId)` (`modules/sales/src/application/finalize-invoice.ts:473-479`: the person's OPEN shift at that branch, oldest first, or null). `createReceipt` accepts null (`credit.ts:567`, `shiftId ?? null`) and **does not require a shift** for receipts, unlike invoices, which raise `SHIFT_REQUIRED` when shift control is on (`finalize-invoice.ts:495-497`). So no open shift gives a receipt with no shift attached and no error.
- Other checks inside `createReceipt`: customer exists, payment mode enabled, posting date inside an open period, journal posted, audit and outbox written (`credit.ts:546-600`).

Consequences. The execute port must reproduce the controller exactly: pass `scope(req)` (`req.subject.branchScope`, `sales.controller.ts:162`) and `openShiftOf(...)`. The branch rule (server-chosen or person-chosen, and what happens when a person has several branches or none) is a business choice that was not in the design; it is added to D-T3b-04 below.

### 4.3 U6: `auth_time` and `requireFreshAuth` (partly resolved; real-token behaviour UNKNOWN)

- `apps/api/src/http.ts:79`: `req.authTime` is set only when `claims.auth_time` is a number.
- `http.ts:525-528`: `requireFreshAuth(req, maxAgeSeconds = 900)` **returns without any check when `req.authTime` is undefined**, and otherwise throws `FRESH_AUTH_REQUIRED` (403, mapped at `:141`) when the login is older than the limit. It therefore **fails open** when the claim is missing.
- Tests prove the three cases with a stub token: stale refused, fresh accepted, none accepted (`apps/api/test/identity-api.test.ts:261-268`).
- The web asks for a new password prompt with `prompt=login` when a sensitive action needs it (`apps/web/src/auth.js:82`).
- The identity provider is Keycloak 26.0 (`infra/docker/compose.yml:64`). No realm export or token mapper is in the repository, so whether real access tokens carry `auth_time` **cannot be shown from the repository** (UNKNOWN). `docs/modules/M02-status.md:35` states the control is expected to work for the identity actions.

Consequence. Step-up cannot be relied on until a real token from the deployed provider is inspected, and the implementation should fail **closed** for financial proposals when `auth_time` is absent (a deliberate difference from the existing fail-open helper). That choice is added to D-T3b-05.

### 4.4 Error mappings for `AI_WRITES_DISABLED` and `AI_PROPOSAL_EXPIRED`

Neither code exists in the status map in `apps/api/src/http.ts` (searched; the map runs from about line 135 to 421). Existing codes that could serve instead: `AI_DISABLED` 503 (`:406`, means the whole assistant is off), `AI_QUOTA_EXCEEDED` 429 (`:407`), `AI_TOOL_DENIED` 403 (`:409`), `FORBIDDEN` 403 (`:139`), `INVALID_TRANSITION` 409 (`:153`, body can carry the state), `AI_APPROVAL_INVALID` 409 (`:411`). Owner decision VF-06 (approved 2026-11-19, `decisions/README.md` table, row VF-06) says: map to existing codes; a new code only with a status mapping. Proposed handling is in D-T3b-11.

### 4.5 API-D3 permission conflict

The conflict has three parts (frozen text in `contracts/05-api-contract-catalogue.md:482-505`, API-D3 and API-D4):

1. **Permission**: API-D3 row 8 requires `ai.recommendation.decide` plus the tool permissions. Seeds (`identity.ts:48, 284`; `0055_m15_ai_foundation.sql:141-142`) give `ai.recommendation.decide` only to franchise_admin and branch_manager. The Cashier, who holds `receipt.create` (`identity.ts` cashier block, line 373 onward) and `customer.create`, would not be able to approve a chat payment under the frozen text. The design proposes tool permission plus `ai.assistant.use` instead (design 7.2 item 2), a deviation.
2. **Path**: contract `/assistant/proposals/{id}/approval`; design `/approve`.
3. **Status**: API-D4 chat variant is "PROPOSED … REQUIRES APPROVAL KC-01" (row Status; KC-01 in `contracts/04-api-architecture-specification.md:35`): the execute step for chat writes is itself an unapproved contract change.

### 4.6 VF-10 seed changes required

Owner decision 3 (RECORDED in `decisions` and `closure/OWNER_DECISION_REGISTER.md:81-85`): chat requires `ai.assistant.use`; Cashier, HR Manager, Field Officer and Auditor receive it by default. State today (VERIFIED): the chat endpoints use `identity.session.view` (`assistant.controller.ts:31, 36, 41`); the registry `ai/*` endpoints use `ai.assistant.use` (`ai.controller.ts:171-258`). Required seed change if the owner chooses D-T3b-01(a): add `ai.assistant.use` to the system roles `cashier`, `hr_manager`, `field_officer` and `auditor` in `SYSTEM_ROLES` (`modules/identity/src/domain/identity.ts`).

The provisioner is additive and runs when a franchise is created (`modules/identity/src/application/access.ts:63-84`, `ON CONFLICT DO NOTHING`), so a change to `SYSTEM_ROLES` alone does **not** reach franchises that already exist; `0055_m15_ai_foundation.sql:141-144` shows the earlier grants were applied by a migration. Existing tenants therefore likely need a migration or a one-off script (UNKNOWN which; not decided here). Order per VF-10: grant first, then require, with a test that each role can chat.

## 5. Decision review

Format for each decision: (1) question; (2) verified facts; (3) recommendation; (4) alternatives and trade-offs; (5) impact; (6) contract change request; (7) seed change; (8) migration dependency; (9) approval. All approval fields are `PENDING`.

### D-T3b-01 Permission that authorises proposing and approving a chat write

1. **Question.** Which permission(s) must a person hold to propose, approve and execute an assistant business write: (a) the tool's own permission plus `ai.assistant.use`, or (b) `ai.recommendation.decide` (frozen API-D3), or (c) (b) plus the tool permission, which is the literal frozen text?
2. **Facts.** API-D3 row 8 (`contracts/05:482-505`, X4). Tool permissions: `add_customer` needs `customer.create`, `record_payment` needs `receipt.create` (`assistant-catalogue.ts:36-37`). `ai.recommendation.decide` is held by franchise_admin and branch_manager only (`identity.ts:48, 284`). `receipt.create` and `customer.create` appear in several role blocks of `identity.ts` (for example `:150, :158, :320, :326, :390, :399, :513, :593`); which role each line belongs to was not mapped line by line here, so the holders (cashier and accountant for `receipt.create`; cashier and field_officer for `customer.create`) are RECORDED from design 7.2 item 2, not re-verified. Chat endpoints today need only `identity.session.view`. Registry approval endpoints use `ai.recommendation.decide` (`ai-actions.controller.ts:969, 997`).
3. **Recommendation.** (a): tool permission plus `ai.assistant.use`, because the people who record payments today are cashiers and accountants, and (c) would make them depend on a manager for every chat receipt, which is a different workflow from the screen.
4. **Alternatives.** (b) or (c): matches the frozen contract and is the most conservative (only two roles), but chat writes become unusable for the roles that do the work, and no manager-approval flow exists to bridge it. (a): usable, widens the set of proposers; revalidation at approve and execute (design 4.2, 11) limits the risk, and amounts can be capped (D-T3b-04).
5. **Impact.** Security: (a) makes the approver the same person as the proposer (no segregation of duties), which is the same as the screen today; (c) would separate them only if the manager is the one approving, which the design does not do (same actor approves). Business: (a) delivers the feature to its users.
6. **Contract change.** Yes for (a): API-D3 row 8, and API-D4 row 8 text, via a change request under `contracts/16`. None for (c).
7. **Seed change.** (a): VF-10 grant of `ai.assistant.use` to cashier, hr_manager, field_officer, auditor (4.6). (c): none.
8. **Migration.** None for the decision itself; existing franchises likely need a role-permission migration (4.6, UNKNOWN).
9. **Owner approval: PENDING.**

### D-T3b-02 Table design, and token versus database state

1. **Question.** Which persistence option: A (new tables in schema `ai`), B (make `ai.approval.recommendation_id` nullable), C (add chat kinds to `ai.recommendation`)? And is state kept in the database only, or also in the signed token?
2. **Facts.** `0055_m15_ai_foundation.sql:51-65, 90`: insert-only `ai.approval` table with NOT NULL `recommendation_id` and an immutability trigger. `0056_m15_a_drafts.sql:15` and `0060_m15_drafts_in_owning_modules.sql:116` replaced the recommendation `kind` CHECK. Signed token: `modules/ai/src/domain/approval.ts` (hash, nonce, expiry; `MAX_TTL_MS = 15 * 60_000` at `:38`). Highest migration is 0087 (X1).
3. **Recommendation.** Option A, database state only (row lock and conditional transition give single use; the token adds a stateless check and no server guarantee).
4. **Alternatives.** B: one approval table, but alters an approved immutable table and weakens its foreign-key guarantee. C: reuses recommendation code, but chat writes are not recommendations (no tiers, evidence or confidence) and the CHECK would be changed a third time. Token as well: defence in depth, more moving parts and a second secret use (`AI_APPROVAL_SECRET`, `config.ts:75`).
5. **Impact.** Security: A leaves the existing audit guarantees untouched. Business: one new migration and a second approval store to operate.
6. **Contract change.** ADC-08 and ADC-10 (`contracts/03`) become real tables: a data-contract update.
7. **Seed change.** None.
8. **Migration.** **Yes** (new tables, partial unique index, trigger, RLS, grants). Number provisional: 0088 (X1). Needs its own approval (D-T3b-11).
9. **Owner approval: PENDING.**

### D-T3b-03 Proposal and approval lifetimes

1. **Question.** How long may a proposal stay open (PENDING) and how long may an approval wait for execution?
2. **Facts.** Token cap 15 minutes (`approval.ts:38`). Policy table `ttl_minutes` default 10, CHECK 1 to 15 (`0055_m15_ai_foundation.sql:156`). Browser idle limit 30 minutes (`docs/modules/M02-status.md:35`). The design chooses none (design 6, "Times").
3. **Recommendation.** One 10-minute lifetime counted from proposal creation, covering approve and execute, never above the 15-minute cap.
4. **Alternatives.** Separate shorter approval window (for example 2 minutes after approval): tighter, one more field and one more expiry path to test. Longer (up to 15): fewer re-proposals, longer exposure.
5. **Impact.** Security: shorter limits stale-card and hijack windows (T1, T5). Business: slow counters may have to re-ask.
6. **Contract change.** None if inside 15 minutes (API-D3 and D4 do not fix a value).
7. **Seed change.** None.
8. **Migration.** Only through D-T3b-02 (`expires_at` column). A configurable value would be configuration, which needs separate approval.
9. **Owner approval: PENDING.**

### D-T3b-04 Financial tiers, thresholds, receipt branch rule

1. **Question.** (i) Is a large payment refused in chat, or does it need a different approver? (ii) What amount thresholds? (iii) How is the receipt branch chosen: server-side rule, or the person's selection, and what happens when a person has none or several?
2. **Facts.** `record_payment` is tier T3 and `add_customer` tier `null` (`assistant-catalogue.ts:36-37`); the browser limits amounts to more than 0 and at most 100,000,000 (`assistant-tools.js`, `record_payment`). The existing recommendation flow supports distinct approver and owner-above-a-quantity rules (`modules/ai/src/application/recommendations.ts:375-460`). No receipt amount threshold exists anywhere I searched. The browser picks the first active branch (4.2); the server only checks scope and that the branch is active (`credit.ts:542-545`).
3. **Recommendation.** First release: refuse chat receipts above an owner-set amount (they go through the screen); no different-approver flow. For the branch: refuse the proposal when the person's scope has more than one branch and none was named, rather than take the first. **No amount is proposed**: it is a business value I cannot derive from the repository.
4. **Alternatives.** Different-approver flow: stronger, but needs a notification and inbox for chat proposals that does not exist (large build). No cap at all: simplest, highest financial exposure. Server picks default branch: fewer questions, risk of posting to the wrong branch.
5. **Impact.** Security: a cap limits loss from a plausible but harmful approval (T2, T10). Business: the cap decides which receipts the cashier may do by chat.
6. **Contract change.** Small: a new error or refusal reason for "above chat limit" (see D-T3b-11) and API-D3 `tier` in the proposal response; additive.
7. **Seed change.** None. (A per-role limit would need a new setting or permission; not proposed.)
8. **Migration.** None for a fixed constant; a configurable limit needs a setting (configuration approval).
9. **Owner approval: PENDING** (the number itself is the owner's).

### D-T3b-05 Step-up authentication

1. **Question.** Which actions need a fresh login, how old may the login be, and what happens when the token carries no `auth_time`?
2. **Facts.** Section 4.3: `requireFreshAuth` default 900 s, fails open without `auth_time` (`http.ts:525-528`); claim read at `http.ts:79`; used by `identity.controller.ts:119` and `security.controller.ts:164`; tests at `identity-api.test.ts:261-268`; web prompt at `auth.js:82`; Keycloak 26.0 (`compose.yml:64`); real tokens' `auth_time` not verifiable from the repository.
3. **Recommendation.** Require step-up at approve for `receipt.create`, not for `customer.create`; keep 900 s unless the owner picks another age; and for financial proposals **refuse when `auth_time` is absent** (fail closed) instead of silently skipping. **Conditional**: the owner should not rely on this control until someone inspects a real token from the deployed provider.
4. **Alternatives.** Use the helper as is (fail open): simplest, but gives no protection if the claim is absent. Step-up for both actions: more friction for new-customer entry. No step-up: no protection against a stale or hijacked session beyond the 30-minute idle limit.
5. **Impact.** Security: lowers, but does not remove, hijacked-session risk (T1). Business: cashiers re-enter their password after a long session; a fail-closed rule would block receipts if the claim is missing, so it must be tested before rollout.
6. **Contract change.** Additive: `stepUp` in the proposal response and the `FRESH_AUTH_REQUIRED` mapping already exist (`http.ts:141`).
7. **Seed change.** None.
8. **Migration.** None. (Identity-provider token configuration, if `auth_time` is absent, is outside the repository and needs the provider owner.)
9. **Owner approval: PENDING.**

### D-T3b-06 Approve and execute as two calls, or one

1. **Question.** Keep the frozen two-step shape (approve, then execute) or merge into one confirm call? Also: which path name, `/approval` (contract) or `/approve` (design)?
2. **Facts.** X3. API-D3 and API-D4 (`contracts/05:482-530`). Recommendation flow is two calls (`apps/api/src/ai.controller.ts:523-560`; approve at `:524`, execute at `:537`).
3. **Recommendation.** Two calls, and use the contract's path `/assistant/proposals/{id}/approval`; change the design, not the frozen contract.
4. **Alternatives.** One call: fewer states, simpler browser, but departs from the frozen contract and loses the separate step-up and re-check moments. Keep `/approve`: needs a contract change request for a name only.
5. **Impact.** Security: two calls keep the approval bound to a hash before any write; both run the same checks. Business: one extra request per write.
6. **Contract change.** None for two calls with `/approval`. One call, or `/approve`: yes.
7. **Seed change.** None.
8. **Migration.** None (the APPROVED state exists in the design either way for two calls).
9. **Owner approval: PENDING.**

### D-T3b-07 Customer creation semantics

1. **Question.** Should the assistant create customers with only name, mobile, village and GSTIN (option a), or should the controller's registration logic be extracted into a shared function (option b)? And may the assistant override duplicate warnings or record consents?
2. **Facts.** Section 4.1. `postCustomer` `crm-admin.controller.ts:156-190`; `createCustomer` and duplicate rules `customers.ts:180-203`; tool fields `assistant-tools.js:66-82`; baseline rule that existing business endpoints are not changed by assistant work (design 4.3, citing `governance/10`).
3. **Recommendation.** Option (a), with parity tests against the controller (same input gives the same customer and the same duplicate refusals), no consents, no duplicate overrides, no category or term from chat. **Conditional**: the owner confirms that a chat-created customer with no category and no credit term is acceptable.
4. **Alternatives.** Option (b): single source of truth, but edits an existing controller (needs approval). Allow override flags: more capability, more risk of duplicate customers.
5. **Impact.** Security: consents stay a deliberate screen action (privacy). Business: customers created by chat have no category defaults until completed on the screen; a duplicate mobile blocks creation, which is correct behaviour.
6. **Contract change.** None for (a) beyond the proposal body.
7. **Seed change.** None.
8. **Migration.** None.
9. **Owner approval: PENDING.**

### D-T3b-08 Retention of proposals and the transition log

1. **Question.** How many days are proposals (which hold names, mobile numbers and amounts) and transitions kept, and what removes them?
2. **Facts.** Assistant history default is 30 days if enabled (`decisions/README.md`, item 7, as cited in design 5.5). Audit retention for assistant records belongs to SI-04, which is **still open** (`decisions/README.md:33`: "SI-04 audit chain and retention, PD-10"). No retention number for audit was found.
3. **Recommendation.** Tie proposals to the audit retention once SI-04 sets it; until then, record that the number is undecided and do not start the migration without a purge or archive rule written down. Never store conversation text (design 5.5).
4. **Alternatives.** Keep forever: simplest, grows personal data without end. Short fixed period (30 days like history): less personal data, but weakens the audit trail for payments.
5. **Impact.** Security and privacy: proposals are personal and financial data. Business: investigations need the record for as long as receipts can be disputed.
6. **Contract change.** None (ADC-08/10 retention rows may need updating).
7. **Seed change.** None.
8. **Migration.** Yes if a purge or archive job or column is included; this is why it must be decided before the migration is written.
9. **Owner approval: PENDING** (depends on SI-04).

### D-T3b-09 Who may read proposals

1. **Question.** May only the proposing person read a proposal, or also an auditor role?
2. **Facts.** Design 11 and `GET /assistant/proposals/:id`. An `auditor` role exists (`identity.ts:612`); it has no `ai.audit.view` among the lines I read (that permission sits in the franchise_admin block at `:49`; I did not read the full auditor list). RLS isolates tenants (`0055` ai tables).
3. **Recommendation.** Proposing person only for the first release; an auditor read path as a later change request.
4. **Alternatives.** Auditor read now: better oversight, new permission and display questions (the card holds personal data).
5. **Impact.** Security: narrower exposure (T13). Business: auditors still see the resulting record and audit log in the owner modules.
6. **Contract change.** None for actor-only.
7. **Seed change.** None for actor-only; an auditor path would grant `ai.audit.view` or a new permission.
8. **Migration.** None for actor-only (RLS plus actor check).
9. **Owner approval: PENDING.**

### D-T3b-10 Rollout of `ASSISTANT_ALLOW_CHAT_WRITES`

1. **Question.** When, where and by whom may the switch be turned on after the gates pass?
2. **Facts.** Section 3: default off (`config.ts:51-52`); capability endpoint (`assistant.controller.ts:31`); an older server gives a newer browser no capability answer, and the browser then blocks writes (checklist 17 G22 row, RECORDED). Gate W8 (design 15). Deployment state UNKNOWN.
3. **Recommendation.** Off everywhere until gates W1 to W7 have recorded evidence on exact commits; then one named test tenant, decided in writing by the owner; production only by a further, separate decision. Deploy the server before the browser.
4. **Alternatives.** Enable for all test tenants at once: faster feedback, wider exposure. Enable in production directly: not recommended.
5. **Impact.** Security: addresses T11. Business: the owner controls when chat writes become available.
6. **Contract change.** None.
7. **Seed change.** None.
8. **Migration.** None. Setting the variable in a deployed environment is a configuration change needing its own approval.
9. **Owner approval: PENDING** (decision for the end of the work; recording it now prevents early enablement).

### D-T3b-11 Migration approval and new error codes

1. **Question.** (i) Does the owner approve the migration as a separate step, after the data design (D-T3b-02) and after D-T3b-03, 04, 08 are decided? (ii) For the two situations "writes switched off" and "proposal expired", does the owner approve new codes or mapping to existing ones?
2. **Facts.** X1 (highest migration 0087; 0088 provisional). Status map `apps/api/src/http.ts` (X5, 4.4): `AI_WRITES_DISABLED` and `AI_PROPOSAL_EXPIRED` are absent. VF-06 rule (approved 2026-11-19): map to existing codes, new code only with a status mapping. VF-02 (`decisions/README.md` table): migration separately approved.
3. **Recommendation.** (i) Approve the migration only after its SQL is written and reviewed; use the highest number plus one on the day, re-verified. (ii) Writes switched off: a new `AI_WRITES_DISABLED` mapped to 403, because `AI_DISABLED` (503) means the whole assistant is off and the browser needs to tell them apart. Expired: no new code; use `INVALID_TRANSITION` (409, `http.ts:153`) with the state `EXPIRED` in the body, in line with VF-06. (Design 7.3 proposed a new code for both.)
4. **Alternatives.** New code for expired too (clearer for clients, one more code to maintain). Both mapped to existing codes (`FORBIDDEN` 403 for writes off): no new code, but the browser cannot distinguish writes-off from missing permission without parsing the message.
5. **Impact.** Security: the migration adds RLS-protected tables with no DELETE grant and an immutability trigger; it must pass the migrations CI job and the RLS check. Business: none visible.
6. **Contract change.** Yes: error-code table additions (VF-06 mapping table, WP-T9) and the data contracts of D-T3b-02.
7. **Seed change.** None.
8. **Migration.** **This decision is the migration approval.** Number provisional (X1).
9. **Owner approval: PENDING.**

## 6. Browser-switch work package (added; absent from the design's decision list)

**WP-T3b-F: Browser client switch.** The browser currently performs the writes itself: `add_customer` calls `POST /customers` and `record_payment` calls `POST /receipts` with the person's token and a client-made Idempotency-Key (`apps/web/src/assistant-tools.js:66-82, 83-111`); typed commands do the same (`apps/web/src/assistant.js:457-515`, per design F14). Work to do after the server endpoints exist:

1. Replace both tool bodies and both typed commands with propose, then (on the confirmation tap) approve, then execute; one code path for both origins.
2. Show the card from the **server's** display rows, not from model arguments; send the `payloadHash` the person saw.
3. Report success only on a verified EXECUTED response; on a lost reply read `GET /assistant/proposals/:id`.
4. Read `approvalRequired` from `GET /assistant/capabilities` and keep failing closed if the call fails.
5. Remove the receipt branch choice (`branches[0]`) from the browser (D-T3b-04).
6. Re-run the real-browser harness (gates W4, W6).

Depends on: the API endpoints, D-T3b-04 and D-T3b-06. Needs no migration or seed change by itself. The existing confirmation controller (`assistant-confirm.js`) can stay as the tap control.

## 7. Dependencies between decisions

- D-T3b-02, 03, 08 and 11 together fix the migration; it should not be drafted before 02, 03, 08 are answered.
- D-T3b-01 decides whether VF-10 and a contract change request are needed.
- D-T3b-05 and 07 are conditional on evidence (a real token; the owner's acceptance of category-less customers).
- D-T3b-10 can be answered last but should be recorded now.

## 8. Evidence still incomplete (does not block the decisions; gates implementation or release)

| #   | Gap                                                                                                                                                                                          | Needed for                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| E1  | ~~CI not re-read~~ closed 2026-11-20 (section 3); job pass counts not re-read                                                                                                                | none                              |
| E2  | Running state of the test server (live container environment, whether the guard answers `GET /assistant/capabilities` with `chatWrites:false`) not inspected; production environment unknown | D-T3b-10, G21                     |
| E3  | Whether real tokens carry `auth_time`                                                                                                                                                        | D-T3b-05                          |
| E4  | Whether `GET /branches` is filtered by branch scope                                                                                                                                          | D-T3b-04                          |
| E5  | How `ai.assistant.use` reaches existing franchises (migration or script)                                                                                                                     | D-T3b-01, VF-10                   |
| E6  | U1 permission-cache window; U2 reversal process for a wrong receipt; U5 live exposure                                                                                                        | test design; owner risk awareness |
| E7  | Audit retention (SI-04 open)                                                                                                                                                                 | D-T3b-08                          |

## 9. Explicit approvals still required

1. Owner decision on D-T3b-01 to D-T3b-11 (all PENDING above).
2. Separate migration approval (D-T3b-11).
3. Contract change requests: API-D3 and API-D4 authorization text if D-T3b-01(a); API-D3 path if `/approve` is kept; KC-01 (execute step for chat writes); new error codes; ADC-08 and ADC-10.
4. VF-10 seed change, including how existing franchises are updated.
5. Approval to edit any existing controller if D-T3b-07(b) is chosen.
6. Approval for any configuration or deployment change (the switch, lifetimes if made configurable).
7. Owner decision on enabling writes after gates (W8).
8. If the owner wants a Security Lead confirmation of the design, a person in that role must give it; none is claimed here.

## 10. Recommended answer sheet (for the owner's convenience; all PENDING)

| Decision | Recommendation (not approved)                                                                                    | Needs                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 01       | (a) tool permission plus `ai.assistant.use`                                                                      | contract CR, VF-10 seed                     |
| 02       | Option A, database state only                                                                                    | migration (0088 provisional)                |
| 03       | One 10-minute lifetime from creation                                                                             | none                                        |
| 04       | Cap on chat receipts (owner's number), no second approver, no automatic first branch                             | the owner's number                          |
| 05       | Step-up for receipts at 900 s, fail closed without `auth_time`; check a real token                               | IdP check                                   |
| 06       | Two calls, contract path `/approval`                                                                             | none                                        |
| 07       | Option (a), restricted fields, parity tests                                                                      | owner acceptance of category-less customers |
| 08       | Follow audit retention once SI-04 decides; write the purge rule first                                            | SI-04                                       |
| 09       | Proposing person only                                                                                            | none                                        |
| 10       | Off until W1 to W7; test tenant first                                                                            | written owner decision later                |
| 11       | Separate migration approval after SQL review; `AI_WRITES_DISABLED` 403 new; expired via `INVALID_TRANSITION` 409 | VF-06 mapping table                         |
