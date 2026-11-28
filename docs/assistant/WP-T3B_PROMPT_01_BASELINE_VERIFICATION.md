# WP-T3b Prompt 01: Baseline Verification and Implementation Entry Gate

Date of inspection: 2026-11-20. Mode: read-only. This report is the only file created. No source, migration, schema, dependency or configuration was changed; no user file was overwritten or discarded; production chat writes were not enabled; no approval or test evidence was invented. Prompt 02 was not started.

**Status labels** (as the prompt asks): **VERIFIED** (checked in this inspection, evidence given), **APPROVED** (an explicit owner decision exists in the repository), **PENDING** (needs an owner decision, none recorded), **BLOCKED** (cannot proceed until something else is done), **UNKNOWN** (the repository cannot answer). A technical recommendation is never an approval.

## 0. Verdict

**BLOCKED — APPROVALS PENDING.**

The technical baseline is VERIFIED: PR #104 is in `main`, the capability guard is implemented and fails closed, the migration baseline is clear, and every security dependency the design relies on exists. What blocks entry is that none of the eleven decisions D-T3b-01 to D-T3b-11 has an owner approval, the migration has no approval, and the contract and permission seed changes have no approval. Nothing in this report approves any of them.

## 1. Git baseline

| #   | Check                                    | Result                                                                                                                                                                                                                                                                                                                       | Status   |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| G1  | Current branch and HEAD                  | `107-wp-t3b-implementation-kickoff-readiness`, HEAD `4252b5be2256b05f6d71dc0e2eeb9507cee4ffdc` (merge of #106)                                                                                                                                                                                                               | VERIFIED |
| G2  | PR #104 merge commit in current main     | `f84f3e037d4a67d352ea209605d369e4c3cd60cb` ("Merge pull request #104 from Nexorai-Research/feat/assistant-chat-writes-guard") is an ancestor of local `main`, `origin/main` and `HEAD` (`git merge-base --is-ancestor`, all true). `gh pr view 104`: MERGED, mergedAt 2026-11-19T15:25:27Z, same merge commit                    | VERIFIED |
| G3  | Local `main` versus `origin/main`        | Local `main` = `f84f3e0` (the #104 merge itself). `origin/main` = `94a0617` (#109). Local `main` is 0 commits ahead and 14 behind: **behind, not diverged**. The local `main` branch is stale and was not touched                                                                                                              | VERIFIED |
| G4  | `HEAD` versus `origin/main`              | `HEAD` is 0 ahead and 4 behind `origin/main` (the missing commits are #108 and #109, `feat(deploy)` and `fix(deploy)`). Between `HEAD` and `origin/main` there is no change to `database/migrations`, `apps/api/src/assistant*`, `config.ts`, `http.ts`, `apps/web/src/assistant*` or `modules/ai`                          | VERIFIED |
| G5  | Working-tree status                      | Modified (uncommitted, user work): `docs/assistant/interaction/17-wp-i17-milestone-execution-checklist.md` (7 inserted and 7 deleted lines, the G22 row). Untracked (user work): `docs/assistant/WP-T3B_SERVER_SIDE_APPROVAL_DESIGN.md`, `docs/assistant/WP-T3B_IMPLEMENTATION_KICKOFF.md`, `docs/assistant/WP-T3B_OWNER_DECISION_REVIEW.md`. This report adds a fifth path | VERIFIED |
| G6  | Post-merge CI                            | `gh run view` on 2026-11-20: run 44554624099 (head `f84f3e0`) all 8 jobs success; post-merge-tests for #106 (44569740612), #108 (44579116531), #109 (44582835683) success. Job pass counts not re-read                                                                                                                       | VERIFIED |
| G7  | Deployment of the guard                  | `deploy` run 44583536707 on `94a0617` (contains `f84f3e0`) succeeded 2026-11-19 18:02 UTC (EC2 test server). The live server was not inspected                                                                                                                                                                              | VERIFIED (workflow); UNKNOWN (live state) |

Consequence. The three WP-T3b documents and the checklist change exist only in the working tree. They are not part of any commit, so a fresh checkout cannot see the design the work depends on. Committing them needs the user's instruction; I did not commit. If work continues on this branch, `HEAD` should first be brought up to `origin/main` (a decision for the user; not done).

## 2. Capability guard status

Read in the code on `HEAD`; the same files are identical on `origin/main` (G4).

| #   | Check                                    | Evidence                                                                                                                                                                                                                                                                                                                                          | Status   |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| C1  | `GET /assistant/capabilities`            | `apps/api/src/assistant.controller.ts:31` `@Get('assistant/capabilities') @RequirePermission('identity.session.view')` returns `this.turn.capabilities()`; `assistant-orchestrator.ts:105-107` returns `{ chatWrites: this.cfg?.allowWrites === true }`                                                                                       | VERIFIED |
| C2  | Switch default OFF                       | `apps/api/src/config.ts:52` `allowWrites = env.ASSISTANT_ALLOW_CHAT_WRITES === 'true'` (only the exact string; `1` stays off); set into the assistant config at `:92`; type at `:19`. `.env.example:38` has it only as a comment                                                                                                                    | VERIFIED |
| C3  | Model-originated writes blocked          | `assistant-catalogue.ts:104` `if (meta.class === 'C' && !allowWrites) refusals.push({ tool: name, reason: 'BLOCKED' })`; the orchestrator passes the server setting (`assistant-orchestrator.ts:57`); class C tools are `add_customer` and `record_payment` (`assistant-catalogue.ts:36-37`); refused tool calls never reach the browser and a fixed "writes off" sentence is added (`assistant-catalogue.ts:108-109`) | VERIFIED |
| C4  | Typed-command writes blocked             | Browser: `apps/web/src/assistant.js:183-189` `writesAllowed()`; the typed `add_customer` skill checks it at about `:467` and the typed `receive_payment` skill at about `:489` and returns the "switched off" card; the model-tool confirmation `confirmAsk` checks it at `:256-258` and resolves `'blocked'`                                    | VERIFIED (code read); browser run not re-executed here |
| C5  | Fail closed                              | Browser: any error from the capability call returns `false` (`assistant.js:185-188`). Server: a missing or non-`true` setting gives `chatWrites:false`; with no assistant configured `this.cfg` is null, so also false (`assistant-orchestrator.ts:106`; test below)                                                                              | VERIFIED |
| C6  | Authentication enforced                  | The route declares `identity.session.view`; the global guard defaults to deny when no permission is declared (`apps/api/src/http.ts`, the guard around lines 70-90: "endpoint declares no permission" gives FORBIDDEN) and verifies the bearer token first; the test expects 401 without a token                                                   | VERIFIED |
| C7  | Tests exist for the guard                | `apps/api/test/assistant-writes-guard-api.test.ts`: payment tool removed when off for a cashier who holds `receipt.create` (`:37`), reads kept (`:50`), passes when on (`:57`), capabilities: off gives `{chatWrites:false}`, on gives `{chatWrites:true}`, no token gives 401, no assistant gives false (`:64-88`). I did not run them in this inspection; the checklist (RECORDED) and CI run 44554624099 are the evidence that they passed | VERIFIED (exist); passing is RECORDED/CI, not re-run |
| C8  | Production chat writes remain OFF        | In code the default is OFF (C2). `infra/aws/compose.yml` passes only PUBLIC_URL, OIDC and Keycloak variables to the containers; `ASSISTANT_ALLOW_CHAT_WRITES` appears in no workflow, compose or deploy file (repository-wide search: only `.env.example` comment, `config.ts`, tests and documents). The server's own `.env` and live containers were not inspected. The only deployment target in the repository is the EC2 **test** server; a production environment is not visible | VERIFIED in repository; **UNKNOWN for any live environment** |

Limits worth stating. The switch is an operator setting: setting it to `true` today would re-open browser-confirmed writes with no server approval. WP-T3b exists to make that safe; until it is done, the setting must stay off.

## 3. Owner decision status (documents read)

Documents read in full: `WP-T3B_SERVER_SIDE_APPROVAL_DESIGN.md` (418 lines), `WP-T3B_IMPLEMENTATION_KICKOFF.md`, `WP-T3B_OWNER_DECISION_REVIEW.md` (all three exist). Existing approvals read from `docs/assistant/decisions/README.md` and `closure/OWNER_DECISION_REGISTER.md`.

### 3.1 What IS approved (APPROVED, from the decision register, 2026-11-19)

| Item  | Approved                                                                                | Remaining                                                       |
| ----- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| VF-01 | API-layer execute step that verifies the approval (at least for `record_payment`)       | detailed design (exists, unapproved) and tests ST-15, ST-16     |
| VF-02 | Decide the approval record after VF-01                                                  | data design and a separately approved migration: **not given**  |
| VF-04 | `add_customer` stays Class C with server-side approval                                  | none stated                                                     |
| VF-10 | Grant `ai.assistant.use` by default first, then require it (approved as the recommended option) | seed change implementation and a test that each role can chat |
| VF-06 | Map proposed codes to existing codes; a new code only with a status mapping             | the full mapping table (WP-T9)                                  |

These approve the direction. They do not answer any D-T3b question.

### 3.2 D-T3b-01 to D-T3b-11

I searched `docs/` for any recorded decision on D-T3b items: they appear only in the three WP-T3b documents, each marked open or PENDING. No file records an owner answer.

| Decision | Subject                                  | Owner approval          | Technical recommendation (not an approval)                |
| -------- | ---------------------------------------- | ----------------------- | --------------------------------------------------------- |
| D-T3b-01 | Permission authorising chat writes       | **PENDING**             | tool permission plus `ai.assistant.use`                   |
| D-T3b-02 | Table design; token or database state    | **PENDING**             | option A, database state only                             |
| D-T3b-03 | Lifetimes                                | **PENDING**             | one 10-minute lifetime                                    |
| D-T3b-04 | Financial tiers, thresholds, branch rule | **PENDING**             | cap chat receipts (owner's number), no auto first branch  |
| D-T3b-05 | Step-up                                  | **PENDING** (conditional on a real-token check) | step-up for receipts, fail closed without `auth_time` |
| D-T3b-06 | Two calls or one; path name              | **PENDING**             | two calls, contract path `/approval`                      |
| D-T3b-07 | Customer creation semantics              | **PENDING** (conditional) | option (a), restricted fields                            |
| D-T3b-08 | Retention                                | **PENDING** (depends on SI-04, itself open) | follow audit retention                       |
| D-T3b-09 | Who may read proposals                   | **PENDING**             | proposing person only                                     |
| D-T3b-10 | Rollout                                  | **PENDING**             | off until gates; test tenant first                        |
| D-T3b-11 | Migration approval and new error codes   | **PENDING**             | separate approval after SQL review                        |

### 3.3 Contract change requests, seed changes, migration approval

| Item                                            | Needed                                                                                                                                                                                                  | Status   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| API-D3 authorization text                       | Frozen text requires `ai.recommendation.decide` plus tool permissions (`contracts/05-api-contract-catalogue.md:482-505`); only franchise_admin and branch_manager hold the first (`modules/identity/src/domain/identity.ts:48, 284`). Conflicts with D-T3b-01(a) | PENDING (CR not filed) |
| API-D3 path                                     | contract `/assistant/proposals/{id}/approval`, design `/approve`                                                                                                                                         | PENDING  |
| API-D4 chat execute step (KC-01)                | status "PROPOSED … REQUIRES APPROVAL KC-01" (`contracts/05` API-D4 row Status; `contracts/04:35`)                                                                                                         | PENDING  |
| Capability response `approvalRequired`          | additive                                                                                                                                                                                                  | PENDING  |
| New error codes `AI_WRITES_DISABLED`, `AI_PROPOSAL_EXPIRED` | absent from the status map (`apps/api/src/http.ts`; checked). Existing: `AI_DISABLED` 503 `:406`, `AI_QUOTA_EXCEEDED` 429 `:407`, `AI_TOOL_DENIED` 403 `:409`, `AI_ARGS_INVALID` 400 `:410`, `AI_APPROVAL_INVALID` 409 `:411`, `PAYLOAD_CHANGED` 409 `:414`, `INVALID_TRANSITION` 409 `:153`, `FRESH_AUTH_REQUIRED` 403 `:141`, `FORBIDDEN` 403 `:139` | PENDING (VF-06 mapping table not approved) |
| Data contracts ADC-08, ADC-10                   | become real tables                                                                                                                                                                                       | PENDING  |
| VF-10 seed change                               | add `ai.assistant.use` to the system roles Cashier, HR Manager, Field Officer and Auditor in `SYSTEM_ROLES`. Today only franchise_admin (`identity.ts:46`), branch_manager (`:282`), inventory_keeper (`:412`), purchase_officer (`:452`) and accountant (`:485`) hold it. Existing franchises need a migration or script because the provisioner is additive and runs at franchise creation (`modules/identity/src/application/access.ts:63-84`) | Direction APPROVED (2026-11-19); the change itself not implemented and the method for existing franchises UNKNOWN |
| Migration approval                              | none given; VF-02 requires it separately                                                                                                                                                                  | PENDING / **BLOCKED** for any migration work |

### 3.4 Unknowns U3, U4, U6

| #  | Question                                | Resolution (from `WP-T3B_OWNER_DECISION_REVIEW.md` sections 4.1 to 4.3; spot-checked again below)                                                                                                                                                                                            | Status                         |
| -- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| U3 | Customer consent and credit rules       | `postCustomer` (`apps/api/src/crm-admin.controller.ts:156-190`): consents need `customer.consent` and only when sent; duplicate mobile or village-name refused by `createCustomer` unless override flags are sent (`modules/customer/src/application/customers.ts:180-203`); credit term from the category default only if the customer has a category. The assistant sends name, mobile, village, GSTIN | Facts VERIFIED; owner choice (D-T3b-07) PENDING |
| U4 | Receipt branch and shift source         | Branch: chosen by the browser (first active branch), validated by the server against the person's scope (`modules/credit/src/application/credit.ts:542-545`). Shift: `openShiftOf` (`modules/sales/src/application/finalize-invoice.ts:473-479`) returns the person's open shift or null; `createReceipt` accepts null (`credit.ts:567`) and does not require a shift | Facts VERIFIED; whether `GET /branches` is scope-filtered UNKNOWN |
| U6 | `auth_time` and `requireFreshAuth`      | `http.ts:79` reads `auth_time` only if numeric; `http.ts:525-528` `requireFreshAuth` returns without a check when it is absent (fails open); tests at `apps/api/test/identity-api.test.ts:261-268`. Keycloak 26.0 is the provider (`infra/docker/compose.yml:64`); no realm export in the repository, so a real token's claim is not shown | Behaviour VERIFIED; **real-token presence UNKNOWN** |
| U1, U2, U5 | Permission cache window; reversal process; live exposure | not investigated by the review; unchanged                                                                                                                                                                                                                                       | UNKNOWN                        |

## 4. Contract and permission status (summary)

- The frozen baseline is unmodified: `git status` shows no change under `docs/assistant/contracts/`.
- The permission seeds are unmodified: no change under `modules/identity/` or `database/migrations/`.
- All contract change requests and the VF-10 implementation are PENDING (3.3).

## 5. Migration status

| #   | Check                                    | Result                                                                                                                                                                                                                                                                                         | Status   |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| M1  | Highest existing migration               | `database/migrations/0087_m03_warehouse_kinds_more.sql`, 87 files, no duplicate numbers (`ls | sed 's/_.*//' | sort | uniq -d` empty). Same list on `origin/main`. `0001` to `0087` therefore exist, including `0078_m14_communications.sql` and `0079_m09_promise_installments.sql`                  | VERIFIED |
| M2  | Is 0088 available                        | No file starting `0088` exists locally, on `origin/main`, or in any remote branch tree I listed (no remote branch contains a migration above 0087). **0088 is free today.** It can be taken by any branch before WP-T3b's migration is written, so it must be re-checked on the day              | VERIFIED today; provisional                              |
| M3  | The earlier "0078" claim                 | The design says the latest is 0077 and the next free is 0078 (lines 17, 37, 234, 365, 377). That is stale (M1). The design has not been corrected                                                                                                                                             | VERIFIED stale; correction PENDING                       |
| M4  | Migration created or applied             | None by this work. #104 added none                                                                                                                                                                                                                                                             | VERIFIED |
| M5  | Migration approval                       | None                                                                                                                                                                                                                                                                                           | PENDING  |

## 6. Security dependency status

| #   | Dependency                               | Evidence                                                                                                                                                                                                                                                                                                                                                                           | Status   |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| S1  | Signed approval token                    | `modules/ai/src/domain/approval.ts`: HMAC-SHA256 token over canonical JSON (`:22-50`), claims tenant, actor, action, target, payload hash, tool version, policy version, expiry, nonce; secret at least 32 characters (`:42`); `timingSafeEqual` signature check; maximum life `MAX_TTL_MS = 15 * 60_000` (`:38`, enforced `:43`)                                          | VERIFIED |
| S2  | Payload hash and verification            | `canonicalJson` (sorted keys, refuses non-finite numbers) and `payloadHash` (SHA-256) at `:7-20`; `verifyApproval` (`:59-76` region) denies on malformed token, bad signature, expiry, different tenant, actor, action or target, tool or policy version change, payload changed, nonce already used                                                                    | VERIFIED |
| S3  | Nonce and replay protection              | `ai.approval` has primary key `(tenant_id, nonce)`, insert-only, immutability trigger denying update and delete (`database/migrations/0055_m15_ai_foundation.sql:50-65, 90`). `executeRecommendation` loads the recommendation `FOR UPDATE` (`recommendations.ts:225-226`, called with lock `true`), reads spent nonces, verifies, then inserts the nonce in the same transaction | VERIFIED |
| S4  | `executeRecommendation` transaction      | `modules/ai/src/application/recommendations.ts` (function at about `:467`): checks the token is present, `assertAiAllowed(tx,'ai.execute')`, requires status ACCEPTED, validates payload, verifies the token against the **stored** payload, inserts the nonce, calls the injected port, updates status and `domain_ref`, logs the invocation, all on the caller's `tx`. The domain module stays the system of record through `DraftPort`/`DraftPorts` | VERIFIED |
| S5  | Idempotency records                      | `packages/kernel/src/platform-ports.ts:9-25` `idempotent()`: record keyed by tenant, scope, key; reused key with a different request hash gives `IDEMPOTENCY_KEY_REUSED`; in progress gives `IDEMPOTENCY_IN_PROGRESS`; completed repeat returns the stored response; the record lives in the business transaction. HTTP side `apps/api/src/idempotency.ts:8` (key pattern `^[A-Za-z0-9._:-]{16,128}$`, `:10-16`), `runIdempotent` (`:49-58`). Mapping `http.ts:137-138` (422, 409) | VERIFIED |
| S6  | `requireFreshAuth` and `auth_time`       | `http.ts:525-528` and `:79` (see U6): fails open when the claim is absent. Used at `identity.controller.ts:119` and `security.controller.ts:164`                                                                                                                                                                                                                                       | VERIFIED (behaviour); real tokens UNKNOWN |
| S7  | Tenant and branch authorization          | `Subject` resolved per request with tenant, roles, branch scope and permissions (`packages/authz/src/index.ts:616-640`); decision denies a resource of another tenant and a branch outside the subject's scope (`:672-679`); row-level security on `ai` tables (`0055:64`, `shared.apply_tenant_rls`); `createReceipt` refuses a branch outside scope (`credit.ts:544`) and `executeRecommendation` takes `scope` | VERIFIED |
| S8  | Maker-checker                            | `assertNotSelfApproval(actorId, creatorId)` exists (`packages/authz/src/index.ts:684` region); the chat design approves with the same actor, so this rule does not apply to chat writes (decision D-T3b-01/04 consequence)                                                                                                                                                      | VERIFIED (exists); applicability a decision |
| S9  | Error mappings                           | See 3.3 for the codes and lines. The two new codes are absent                                                                                                                                                                                                                                                                                                                    | VERIFIED |
| S10 | Existing recommendation flow             | `ai.controller.ts:523-560`: `POST ai/recommendations/:id/approve` (body carries the hash the person reviewed) and `.../execute`; registry endpoints `ai-actions.controller.ts:969, 997` use `ai.recommendation.decide`                                                                                                                                                              | VERIFIED |

Limit stated plainly (also in the design): none of these can prove a human gesture. A client holding a person's token can still call propose, approve and execute itself; the design adds binding, single use, revalidation, audit and policy, not proof of intent.

Not verified in this inspection: whether the existing approval and idempotency tests pass today (CI run 44554624099 and later runs are green, G6); the permission-cache window (U1).

## 7. Entry gate

| Gate item                                              | Status                                              |
| ------------------------------------------------------ | --------------------------------------------------- |
| PR #104 included in main and CI green                  | VERIFIED                                            |
| Capability guard implemented, fail closed, authenticated | VERIFIED                                          |
| Production chat writes OFF                             | VERIFIED in repository; UNKNOWN for live servers    |
| Design, kickoff, owner decision review documents exist | VERIFIED (all uncommitted)                          |
| Documents committed to the repository                  | **PENDING** (needs the user's instruction)          |
| Migration baseline (highest 0087; 0088 free)           | VERIFIED, provisional                               |
| Security dependencies present                          | VERIFIED                                            |
| Owner decisions D-T3b-01 to D-T3b-11                   | **PENDING** (none approved)                         |
| Contract change requests                               | **PENDING**                                         |
| VF-10 seed change                                      | Direction APPROVED; implementation **PENDING**; existing-franchise method UNKNOWN |
| Migration approval (VF-02, D-T3b-11)                   | **PENDING / BLOCKED**                               |
| U3, U4 facts                                           | VERIFIED; the choices they feed are PENDING         |
| U6 real-token `auth_time`                              | **UNKNOWN**                                         |
| Design corrections (0078, "not on main", line numbers) | **PENDING**                                         |

## 8. Unresolved blockers

| #  | Blocker                                                                                                         | Type              | Who resolves                       |
| -- | --------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------------------------- |
| B1 | No owner decision on D-T3b-01 to D-T3b-11                                                                       | Approval          | Owner                              |
| B2 | No migration approval; no migration SQL exists or may exist yet                                                 | Approval          | Owner                              |
| B3 | Contract change requests not filed or approved (API-D3, D4 and KC-01, error codes, ADC-08 and ADC-10, `approvalRequired`) | Approval          | Contract owner, owner              |
| B4 | VF-10 seed change not implemented; method for existing franchises undecided                                      | Approval and work | M02 owner                          |
| B5 | D-T3b-05 relies on `auth_time`, not confirmed in real tokens                                                    | Evidence          | Identity provider owner            |
| B6 | D-T3b-08 depends on SI-04 audit retention, which is open                                                        | Approval          | Owner                              |
| B7 | Design document stale (0078, "not on main", cited lines) and untracked; the checklist change uncommitted        | Housekeeping      | Engineering; commit on user's instruction |
| B8 | Branch behind `origin/main` by 4 commits (deploy only); local `main` 14 behind                                  | Housekeeping      | User                               |
| B9 | Live server state (guard answering `chatWrites:false`) not inspected                                            | Evidence          | Anyone with access to the test server |

## 9. Exact next implementation step

No code step is allowed yet. The next step, in order:

1. **The owner answers D-T3b-01 to D-T3b-11** in writing (the answer sheet is section 10 of `WP-T3B_OWNER_DECISION_REVIEW.md`; a recommendation there becomes a decision only if the owner states it). Record the answers in `docs/assistant/decisions/` with date and name, as earlier decisions were recorded.
2. In parallel (needs no approval): commit the documents when the user instructs; correct the design for the 0078 number, the "not on main" line and the drifted line references; confirm `auth_time` in a real token; call the test server's `GET /assistant/capabilities`.
3. Then, and only then, the first implementation package is **WP-T3b-B1: the pure domain** (proposal state machine, transition guards, canonical payload and hash binding, tier computation; no database), because it needs only decisions 01, 03, 04 and 06. The migration (WP-T3b-B2) waits for decisions 02, 08, 09, 11 and its own approval, using the highest number plus one verified on the day (0088 today).

Production chat writes stay off throughout; no package changes `ASSISTANT_ALLOW_CHAT_WRITES` before the release decision (D-T3b-10).

Stopped here. Prompt 02 was not started.
