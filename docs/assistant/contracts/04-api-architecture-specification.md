# 04 API Architecture Specification

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

## 1. Existing API conventions that the assistant follows [V]

| Convention                                                                                                                                                                                              | Evidence                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Base path `api/v1` (ADR-C1)                                                                                                                                                                             | `apps/api/src/app.ts` `setGlobalPrefix('api/v1')` |
| Authentication by bearer token; default-deny permission guard on every route unless declared public                                                                                                     | `http.ts`, `m02-permission-coverage.test.ts`      |
| Error body `{type: urn:agro360:error:CODE, title, status, detail, correlationId, ...}` with stable codes and statuses                                                                                   | `ProblemFilter` in `http.ts`                      |
| Correlation id accepted from `X-Correlation-Id` or generated, returned in the same header                                                                                                               | `correlationMiddleware`                           |
| Idempotency: header `Idempotency-Key` (16 to 128 characters of letters, digits, `._:-`), request hash, replay answered with header `Idempotent-Replay: true`; key reuse with another request is refused | `apps/api/src/idempotency.ts`, `CrmBase.write`    |
| Query parameters allow-listed; unknown or repeated parameters refused                                                                                                                                   | `singleValued` in `http.ts`                       |
| Lists answer `{items, total}` with `limit` and `offset`                                                                                                                                                 | `sales.controller.ts`                             |
| Streaming answers as server-sent events (`text`, `done`, `error`)                                                                                                                                       | `assistant.controller.ts`                         |
| Rate limiting: per address before sign-in, per user after                                                                                                                                               | `rate-limit.ts`                                   |
| Counted routes: 1466 decorated, 779 state-changing, in 43 controller files                                                                                                                              | counted when this document was generated          |

## 2. Rules

1. **Reuse existing endpoints.** Business capabilities are reached through their existing routes (`06`); no endpoint duplicates one. Governance of recommendations and actions already has routes (`/ai/recommendations/*`, `/ai/actions/*`, `/ai/audit`) and is reused.
2. **New routes live under `/assistant/*`** and only for what has no existing route: sessions, conversations, memory, tool catalogue, proposals for chat tools.
3. **Thin controllers**: authenticate, validate, call the owning module or the assistant orchestrator, map errors; no business rules in the assistant controllers.
4. **Tenant, user and permissions come only from the verified session**; no route accepts them in body, query or headers from the caller.
5. **State-changing routes require `Idempotency-Key`.** The assistant derives the key from the proposal id so a repeated confirmation returns the first result.
6. **Contract tests** (provider and consumer) exist for every route before it is used by the assistant (`18`).

## 3. API groups

A conversation, B context, C intelligence, D tool execution, E governance. Full per-API contracts: `05`. Existing versus proposed: 15 verified, 12 proposed, 2 gap (of 29); 8 are verified for registry actions and proposed for chat tools.

## 4. Open API items

KC-01 (execute step for chat writes, REQUIRES APPROVAL), KC-07 (cancel and revoke), KC-13 (user context), KC-15 (tool catalogue endpoint), KC-14 (reasoning contract blocked by SI-01).
