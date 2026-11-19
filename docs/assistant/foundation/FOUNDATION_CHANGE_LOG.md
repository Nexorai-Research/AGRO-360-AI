# Foundation Change Log

## Modified

- `apps/api/src/assistant-core.ts`: shared types and limits moved to the contract file; `TOOL_NAMES` exported.
- `apps/api/src/assistant.controller.ts`: logic moved to the orchestrator; thin edge; same routes, permission and status codes.
- `modules/ai/src/public/index.ts`: exports the reasoning port.

## Added (source)

- `apps/api/src/assistant-contract.ts`, `assistant-orchestrator.ts`, `assistant-reasoning.ts`, `assistant-catalogue.ts`
- `modules/ai/src/domain/reasoning.ts`
- `apps/web/src/assistant-session.js` (not wired)

## Added (tests and helpers)

- `apps/api/test/assistant-foundation-api.test.ts`, `apps/api/test/assistant-harness.ts`
- `tests/helpers/reasoning-standin.ts`
- `tests/unit/assistant-fitness.test.ts`, `assistant-reasoning-port.test.ts`, `assistant-session.test.ts`, `assistant-catalogue.test.ts`

## Added (docs)

- `docs/assistant/**` (earlier phases, untracked) and this folder.

## Not changed

`package.json`, lockfile, migrations, workflows, `app.ts`, configuration, other modules, School, Pharma and Hotel products. Nothing is committed or pushed.
