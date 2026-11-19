> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 01 Repository Discovery Report

Method: read-only. `git ls-files`, directory listings, and reading source and docs. No command that changes state was run; nothing was installed, built, migrated or executed.

## 1. What the repository is

| Item     | Finding                                                                                                                                                 | Evidence                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Product  | AGRO 360 AI, multi-tenant agro-retail ERP, "pre-production, partially implemented; nothing is ACCEPTED" **[V]**                                         | `README.md`                                              |
| Shape    | One npm package, modular monolith, 16 logical modules M01-M16 under `modules/*`, subpath imports `#kernel`, `#ai`, ... **[V]**                          | `package.json` `imports`                                 |
| Runtime  | Node >= 24, TypeScript executed by type stripping, `@swc/core` loader for tests **[V]**                                                                 | `package.json`, `scripts/dev/register.mjs`               |
| API      | NestJS 12 on Express, OIDC (Keycloak) JWT via `jose`, permission guards, tenant gate, in-process scheduler **[V]**                                      | `apps/api/src/app.ts`, `tenant-gate.ts`, `scheduler.ts`  |
| Worker   | Relays the transactional outbox to BullMQ/Redis **[V]**                                                                                                 | `apps/worker`, `packages/outbox`                         |
| Web      | Framework-free JS app, PWA shell, encrypted offline journal, 23 UI languages, three.js vendored bundle **[V]**                                          | `apps/web/README.md`, `apps/web/src/vendor/three.min.js` |
| Database | PostgreSQL, 77 forward-only SQL migrations, forced RLS via `shared.apply_tenant_rls`, append-only ledgers via `shared.deny_mutation` **[V]**            | `database/migrations/0001..0077`                         |
| Tests    | `node:test`; `tests/{unit,architecture,integration,perf}`, `apps/*/test`; integration needs real PostgreSQL **[V]**                                     | `package.json` scripts                                   |
| CI       | `.github/workflows/{ci,post-merge-tests,security-scheduled,deploy}.yml`; rules STD-001..STD-011; gitleaks; `npm audit` with reasoned exceptions **[V]** | `docs/ci.md`, `scripts/ci/standards.ts`                  |
| Docs     | `docs/{adr,architecture,engineering,modules,qa,evidence}`, generated `docs/PROGRESS.md`, the spec pack in `AGRO 360 AI/` **[V]**                        | `docs/`                                                  |

## 2. Brief versus reality

| Brief assumption                  | Reality **[V]**                                                                                                                                                                           | Consequence                                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| React                             | No React. `apps/web` is plain JS modules with its own `shell.js`, `ui.js`, `api.js`.                                                                                                      | Assistant UI stays plain JS; no framework introduced.                                                 |
| Vite                              | No Vite config. The web app is served by `scripts/dev/web-serve.ts`; no bundler step except `web:vendor` (three.js).                                                                      | No build pipeline change; ESM served as-is.                                                           |
| Bun Workspaces, Turborepo         | None. `package-lock.json`, one package. CR-013 records the deviation.                                                                                                                     | New code goes under existing `modules/ai`, `apps/api`, `apps/web`, not a new workspace.               |
| Drizzle, Vitest, zod              | `pg` + SQL, `node:test`, JSON-schema checks (no zod). CR-014, CR-015; `docs/engineering/web-ar-assistant.md` states "the repo does not use zod".                                          | Contracts are TypeScript types + JSON schema + hand validation.                                       |
| Python AI service / vector search | `services/ai` is a placeholder (README says so; only a toolchain test). No pgvector or embedding column anywhere. `services/voice` is an empty directory containing only a `.ruff_cache`. | RAG and server voice are **[P]**. Any Python service is a new deployable and needs a decision (R-05). |

## 3. Conventions the baseline follows

1. Module boundaries: modules import others only through `#<module>` public ports along edges in `docs/architecture/module-dag.json`; M15 `allowedImports` is `[]` and M13 and M15 and M16 are "never called by core". Enforced by `tests/architecture/boundaries.test.ts`. **[V]**
2. The API layer composes ports and hands plain data to pure engines (ADR 0016 for M13, ADR 0018 for M15). **[V]**
3. Permission codes are `<domain>.<resource>.<verb>`; new domains need an alias in the DAG file. **[V]**
4. Every tenant table: `tenant_id`, forced RLS, composite FKs; migrations additive and numbered; CI checks it (`rls-check.ts`). **[V]**
5. Mutating commands are idempotent (key row in the same transaction). **[V]**
6. Decisions are ADRs in `docs/adr/NNNN-*.md`; module status in `docs/modules/Mxx-status.md`; per-prompt engineering reports at the repo root (`PROMPT_NN_*.md`) with change classes C1-C3 and safety gates G0-G8. **[V]** (gate list is used consistently in reports 08-12; the full definition text is in the spec pack, not re-read here **[U]**)

## 4. Search results that matter

| Question                                      | Result                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is there a 12-phase assistant roadmap?        | No match for "12-phase" or "Implementation Roadmap" in any `.md`/`.json` outside `node_modules`. **[U]**                                                                                                                                                                                                                                            |
| Is there any vector store or embeddings?      | No `pgvector`, `vector(`, or embedding column in `database/` or `modules/`. **[V]** (one unrelated text hit in `credit/statement-pdf.ts`)                                                                                                                                                                                                           |
| Is there server-side speech (STT/TTS)?        | No route. `POST /ai/voice/parse` takes a **text transcript** only ("audio never reaches the server", `ai-staff.controller.ts`). TTS is the browser's `speechSynthesis`. `web-ar-assistant.md` mentions "existing optional voice service routes"; none was found in `apps/api/src` **[U]** - that sentence is stale or refers to something unmerged. |
| Is conversation or memory stored server-side? | No. Memory is the last 8 turns kept in the browser (`assistant-memory.js`). The server stores only a decision-log row per turn (counts and tool names, never text). **[V]**                                                                                                                                                                         |
| Does the existing assistant run writes?       | Only `add_customer` and `record_payment` (+ UI tools), executed **in the browser** with the user's token after a Yes/No card. **[V]**                                                                                                                                                                                                               |

## 5. Documentation read

`README.md`, `CONTRIBUTING.md`, `docs/ci.md`, `docs/adr/0018`, `docs/architecture/module-dag.json`, `conformance-register.md`, `docs/engineering/web-ar-assistant.md`, `assistant-evals.md`, `docs/modules/M15-status.md`, `M15-pending-work.md`, `PROMPT_12_*.md` (and gate tables of 08-11), `evals/assistant/README.md`. Spec-pack files `D3302/D3304/D3305` were listed (headings only); their rules are referenced, not restated, and should be read in full before Phase 1 **[U]**.

## 6. Not examined (limits of this discovery)

Nothing was executed, so test pass counts, migration state and live behaviour are **not** verified here. The AWS/Caddy profile, Keycloak realm contents, worker internals, the offline sync design and the 23 translation files were not read in depth.
