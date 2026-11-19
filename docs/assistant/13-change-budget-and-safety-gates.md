> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 13 Change Budget, Implementation Boundaries and Safety Gates

Change classes and gates reuse the vocabulary of `PROMPT_08..12_*_REPORT.md` (C1/C2/C3, G0-G8). Their formal definitions live in the Execution Governance material of the spec pack, which was not re-read for this baseline **[U]**; the meanings below are the usage observed in those reports.

## 1. Change classes

| Class | Meaning (as used in the reports)                                            | Needs                                                  |
| ----- | --------------------------------------------------------------------------- | ------------------------------------------------------ |
| C0    | documentation only (this baseline)                                          | none                                                   |
| C1    | tests, additive internal code without behaviour change                      | phase approval                                         |
| C2    | behaviour change inside an approved scope                                   | owner approval of scope                                |
| C3    | schema change, new migration, new dependency or deployable, contract change | explicit owner approval per item **before** it is done |

## 2. Budget per phase (proposal)

Counts are ceilings, not estimates; exceeding one stops the work for re-approval.

| Phase | New files (max) | Existing files touched (max)                                                   | Migrations                    | New dependencies                             | Class |
| ----- | --------------- | ------------------------------------------------------------------------------ | ----------------------------- | -------------------------------------------- | ----- |
| 1     | 6               | 2 (`assistant-core.ts`, controller, only for `contractVersion` after approval) | 0                             | 0                                            | C1    |
| 2     | 10              | 4                                                                              | 0 (usage columns would be C3) | 0                                            | C2    |
| 3     | 8               | 3                                                                              | 1                             | 0                                            | C3    |
| 4     | 12              | 6                                                                              | 1                             | 0                                            | C3    |
| 5     | 6               | 4                                                                              | 0                             | 0                                            | C2    |
| 6     | 6               | 8 (web assistant files)                                                        | 0                             | 0                                            | C2    |
| 7     | 8               | 5                                                                              | 0                             | 0 (server voice: vendor via `fetch`, no SDK) | C2    |
| 8     | 8               | 4                                                                              | 1                             | 0                                            | C3    |
| 9     | 14              | 4                                                                              | 1-2                           | vector extension or service: C3              | C3    |
| 10    | 6               | 5                                                                              | 0                             | 0                                            | C2    |
| 11    | 8               | 4                                                                              | 0-1                           | 0                                            | C2/C3 |
| 12    | 8               | 6                                                                              | 0                             | 0                                            | C1/C2 |

## 3. Implementation boundaries

**May change (with phase approval):** `apps/api/src/assistant*.ts` and new `assistant-*.ts`, `modules/ai/src/**` (+ `public/index.ts`), `apps/web/src/assistant*.js`, `scripts/evals/*`, `evals/assistant/*`, `tests/**`, `docs/assistant/**`, new migrations.

**May change only with an explicit extra approval:** `apps/api/src/app.ts` (registration only), `config.ts` (new env keys), `infra/aws/Caddyfile`, `.github/workflows/*`, `docs/architecture/module-dag*.json`, `package.json` dependencies, `identity` permission seeds.

**Must not change for the assistant:** other modules' domain logic and schemas, RLS helpers (`shared.*`), outbox, auth verification, existing migrations (forward-only), M14/M16 provider contracts, any production credential, `docs/PROGRESS.md` by hand (generated).

**Never introduced:** a second chat path, a second tool registry, a client-side model key, a new frontend framework or bundler, Bun/Turborepo/Drizzle/Vitest/zod (CR-013..015), tenant-supplied model keys (until decided), cross-tenant learning.

## 4. Safety gates (applied at the end of every phase)

| Gate                          | Check                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G0 repository integrity       | correct branch/HEAD, only expected files changed, pre-existing untracked files untouched (`docs/USE_CASE_CHECKLIST.md` was untracked in prompt 12)                  |
| G1 scope and change budget    | diff within section 2; every C3 item approved before it was done                                                                                                    |
| G2 architecture and ownership | `boundaries.test.ts` and DAG tests pass; no module imports a vendor SDK; no duplicated service (list in `05` s5)                                                    |
| G3 data and tenant integrity  | new tables have forced RLS; isolation tests for each; no tenant id from input                                                                                       |
| G4 security and authorization | per-tool permission tests; injection evals pass; no secret in code, logs or prompts; gitleaks clean                                                                 |
| G5 external side effects      | no real message, payment, bank, tax or payroll call; vendor model/voice calls only through ports and only when configured                                           |
| G6 database safety            | migrations apply on a disposable cluster only; forward-only; second run no-op; dev database untouched                                                               |
| G7 validation and testing     | `npm run verify` on the final tree; new tests listed; live eval compared with baseline; exact counts reported                                                       |
| G8 final diff                 | `git status`/diff reviewed against section 4 of the phase report; nothing committed or pushed without the owner (project rule: never commit or push without asking) |

## 5. Stop conditions

Stop and ask if: a DAG edge seems necessary; a migration number conflicts; a critical eval case fails; a test needs the dev database; a dependency is required; the model vendor's terms are unclear; scope exceeds the ceiling; a pre-existing failing test is found (record it, do not hide it).
