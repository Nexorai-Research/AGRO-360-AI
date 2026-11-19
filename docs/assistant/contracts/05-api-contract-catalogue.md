# 05 API Contract Catalogue

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

29 contracts. Common values for every API unless the row says otherwise: authentication by verified bearer token; tenant validation: tenant taken from the token and any tenant identifier in input is refused (SEC-TEN-06); input validation: closed schema, size limits, unknown fields and query parameters refused; error body: Problem document `{type, title, status, detail, correlationId}` [V]; timeout: existing 60 s (whole) and 90 s (stream) for reasoning-bound calls, short bounded timeouts otherwise (values MD-03); versioning: `api/v1` path plus contract version `1.0 at first release; additive optional fields only inside a major version; see `16``; audit: every call recorded with correlation id, outcome and tool or route without content (SEC-AUD-01).

## API-A1 Create session

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-A1                                                                   |
| 2 Purpose                    | Create session                                                           |
| 3 Contract owner             | MOD-001, MOD-006                                                         |
| 4 Method or existing pattern | POST /assistant/sessions                                                 |
| 5 Request schema             | {language?, surface, client hints}                                       |
| 6 Response schema            | {sessionId, expiresAt}                                                   |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Verified staff token; `ai.assistant.use`                                 |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | VALIDATION, FORBIDDEN, RATE_LIMITED; body as above                       |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Key header optional (no business effect)                                 |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Tenant and user never accepted from body; expiry set                     |
| 18 Acceptance criteria       | Session ids not guessable; ends pending proposals on expiry              |
| Status                       | PROPOSED                                                                 |
| Existing implementation      | none                                                                     |

## API-A2 Submit user message

| Item                         | Content                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-A2                                                                                          |
| 2 Purpose                    | Submit user message                                                                             |
| 3 Contract owner             | MOD-006                                                                                         |
| 4 Method or existing pattern | POST /assistant/chat and POST /assistant/chat/stream (event stream)                             |
| 5 Request schema             | {messages[1..40], today?, lang?} [V]; proposed optional {conversationId, client}                |
| 6 Response schema            | {content blocks, stopReason, modelVersion, promptVersion} or events text, done, error [V]       |
| 7 Authentication             | Verified bearer token (existing guard)                                                          |
| 8 Authorization              | Verified token; `identity.session.view` today, `ai.assistant.use` by decision                   |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                            |
| 10 Input validation          | Closed schema; unknown fields refused                                                           |
| 11 Error responses           | VALIDATION_FAILED, RATE_LIMITED, ASSISTANT_NOT_CONFIGURED, ASSISTANT_UNAVAILABLE; body as above |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                        |
| 13 Idempotency               | Not required (no state change); proposals carry own key                                         |
| 14 Pagination                | n/a                                                                                             |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                         |
| 16 Audit                     | Recorded with correlation id and outcome                                                        |
| 17 Contract tests            | Existing behaviour pinned by characterization tests; new fields optional; shape unchanged       |
| 18 Acceptance criteria       | Existing responses byte-compatible; permission change is the only behaviour change              |
| Status                       | VERIFIED (exists), PROPOSED (optional fields)                                                   |
| Existing implementation      | `assistant.controller.ts`                                                                       |

## API-A3 Retrieve conversation

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-A3                                                                   |
| 2 Purpose                    | Retrieve conversation                                                    |
| 3 Contract owner             | MOD-012                                                                  |
| 4 Method or existing pattern | GET /assistant/conversations/{id}                                        |
| 5 Request schema             | path id                                                                  |
| 6 Response schema            | {conversation, messages[]} (own only)                                    |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Verified token; owner of the conversation                                |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | NOT_FOUND (also for other people's ids), FORBIDDEN; body as above        |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | n/a                                                                      |
| 14 Pagination                | Messages paged with limit and offset                                     |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Other user's or tenant's id behaves as not found                         |
| 18 Acceptance criteria       | Only available when history is enabled                                   |
| Status                       | PROPOSED                                                                 |
| Existing implementation      | none                                                                     |

## API-A4 Retrieve conversation history

| Item                         | Content                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------ |
| 1 API identifier             | API-A4                                                                         |
| 2 Purpose                    | Retrieve conversation history                                                  |
| 3 Contract owner             | MOD-012                                                                        |
| 4 Method or existing pattern | GET /assistant/conversations?limit&offset                                      |
| 5 Request schema             | allow-listed query: limit, offset, status                                      |
| 6 Response schema            | {items[], total}                                                               |
| 7 Authentication             | Verified bearer token (existing guard)                                         |
| 8 Authorization              | Verified token; own items                                                      |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                           |
| 10 Input validation          | Closed schema; unknown fields refused                                          |
| 11 Error responses           | VALIDATION (unknown parameter refused); body as above                          |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back       |
| 13 Idempotency               | n/a                                                                            |
| 14 Pagination                | limit and offset; `{items, total}` as existing lists [V]                       |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                        |
| 16 Audit                     | Recorded with correlation id and outcome                                       |
| 17 Contract tests            | Unknown query parameters refused as in existing controllers [V `singleValued`] |
| 18 Acceptance criteria       | Returns nothing when history is off                                            |
| Status                       | PROPOSED                                                                       |
| Existing implementation      | none                                                                           |

## API-A5 Cancel interaction

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-A5                                                                   |
| 2 Purpose                    | Cancel interaction                                                       |
| 3 Contract owner             | MOD-006, MOD-001                                                         |
| 4 Method or existing pattern | POST /assistant/turns/{turnId}/cancel                                    |
| 5 Request schema             | path id                                                                  |
| 6 Response schema            | {cancelled: true, state}                                                 |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Verified token; owner of the turn                                        |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | NOT_FOUND; body as above                                                 |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Idempotent by turn id                                                    |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Pending proposal of the turn becomes CANCELLED; no side effect           |
| 18 Acceptance criteria       | After cancel no execution can occur for that turn                        |
| Status                       | PROPOSED (client abort exists [V])                                       |
| Existing implementation      | none                                                                     |

## API-A6 Close session

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-A6                                                                   |
| 2 Purpose                    | Close session                                                            |
| 3 Contract owner             | MOD-001, MOD-006                                                         |
| 4 Method or existing pattern | POST /assistant/sessions/{id}/close                                      |
| 5 Request schema             | path id                                                                  |
| 6 Response schema            | {closed: true}                                                           |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Verified token; owner                                                    |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | NOT_FOUND; body as above                                                 |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Idempotent                                                               |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Pending proposals expire                                                 |
| 18 Acceptance criteria       | Session ids unusable afterwards                                          |
| Status                       | PROPOSED                                                                 |
| Existing implementation      | none                                                                     |

## API-B1 Retrieve authorized user context

| Item                         | Content                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| 1 API identifier             | API-B1                                                                                    |
| 2 Purpose                    | Retrieve authorized user context                                                          |
| 3 Contract owner             | MOD-004, MOD-006                                                                          |
| 4 Method or existing pattern | GET /assistant/context/user                                                               |
| 5 Request schema             | none                                                                                      |
| 6 Response schema            | {userId, roleNames, permissions needed for features, branchScope, language}               |
| 7 Authentication             | Verified bearer token (existing guard)                                                    |
| 8 Authorization              | Verified token                                                                            |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                      |
| 10 Input validation          | Closed schema; unknown fields refused                                                     |
| 11 Error responses           | UNAUTHENTICATED; body as above                                                            |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                  |
| 13 Idempotency               | n/a                                                                                       |
| 14 Pagination                | n/a                                                                                       |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                   |
| 16 Audit                     | Recorded with correlation id and outcome                                                  |
| 17 Contract tests            | Derived from the token and directory only [V `access-resolver.ts`]                        |
| 18 Acceptance criteria       | No personal data beyond display name; permission list limited to assistant-relevant codes |
| Status                       | PROPOSED (no route found for 'me' [V absence])                                            |
| Existing implementation      | None                                                                                      |

## API-B2 Retrieve current application context

| Item                         | Content                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-B2                                                                                               |
| 2 Purpose                    | Retrieve current application context                                                                 |
| 3 Contract owner             | MOD-005, MOD-006                                                                                     |
| 4 Method or existing pattern | Client hints sent inside the turn request; validated server-side by POST /assistant/context/validate |
| 5 Request schema             | {route, hints[]}                                                                                     |
| 6 Response schema            | {validated hints, rejected hints}                                                                    |
| 7 Authentication             | Verified bearer token (existing guard)                                                               |
| 8 Authorization              | Verified token                                                                                       |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                                 |
| 10 Input validation          | Closed schema; unknown fields refused                                                                |
| 11 Error responses           | VALIDATION; body as above                                                                            |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                             |
| 13 Idempotency               | n/a                                                                                                  |
| 14 Pagination                | n/a                                                                                                  |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                              |
| 16 Audit                     | Recorded with correlation id and outcome                                                             |
| 17 Contract tests            | Hints cannot widen access; ids checked through owner endpoints                                       |
| 18 Acceptance criteria       | Hostile hint corpus rejected or ignored                                                              |
| Status                       | PROPOSED (client-side scan exists [V `assistant-page.js`])                                           |
| Existing implementation      | none                                                                                                 |

## API-B3 Retrieve authorized business context

| Item                         | Content                                                                                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-B3                                                                                                                                                                                                          |
| 2 Purpose                    | Retrieve authorized business context                                                                                                                                                                            |
| 3 Contract owner             | MOD-004                                                                                                                                                                                                         |
| 4 Method or existing pattern | GET /context/business, /branches, /sales, /inventory, /products, /customers, /finance, /compliance, /payroll, /communications, /projections, /ai                                                                |
| 5 Request schema             | allow-listed query; unknown parameters refused [V]                                                                                                                                                              |
| 6 Response schema            | Context elements with status, provenance, freshness, classification [V]                                                                                                                                         |
| 7 Authentication             | Verified bearer token (existing guard)                                                                                                                                                                          |
| 8 Authorization              | Per-kind permission (`reports.sales`, `inventory.view`, `product.view`, `customer.view`, `reports.financial`, `compliance.registers.view`, `hr.salary.view`, `crm.greeting.manage`) [V `context.controller.ts`] |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                                                                                                                                            |
| 10 Input validation          | Closed schema; unknown fields refused                                                                                                                                                                           |
| 11 Error responses           | VALIDATION, FORBIDDEN, NOT_FOUND; body as above                                                                                                                                                                 |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                                                                                                                                        |
| 13 Idempotency               | Reads only                                                                                                                                                                                                      |
| 14 Pagination                | Limits clamped at 200 [V]                                                                                                                                                                                       |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                                                                                                                                         |
| 16 Audit                     | Recorded with correlation id and outcome                                                                                                                                                                        |
| 17 Contract tests            | Existing suites unchanged; assistant grounding evaluations                                                                                                                                                      |
| 18 Acceptance criteria       | Equals owner reports for the same filters                                                                                                                                                                       |
| Status                       | VERIFIED                                                                                                                                                                                                        |
| Existing implementation      | `context.controller.ts`                                                                                                                                                                                         |

## API-B4 Validate context freshness

| Item                         | Content                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-B4                                                                                       |
| 2 Purpose                    | Validate context freshness                                                                   |
| 3 Contract owner             | MOD-004                                                                                      |
| 4 Method or existing pattern | Fields on every element (freshness class, age, lag) and live-read option [V per `PROMPT_12`] |
| 5 Request schema             | same as API-B3                                                                               |
| 6 Response schema            | freshness and lag per element                                                                |
| 7 Authentication             | Verified bearer token (existing guard)                                                       |
| 8 Authorization              | As API-B3                                                                                    |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                         |
| 10 Input validation          | Closed schema; unknown fields refused                                                        |
| 11 Error responses           | As API-B3; body as above                                                                     |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                     |
| 13 Idempotency               | Reads only                                                                                   |
| 14 Pagination                | n/a                                                                                          |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                      |
| 16 Audit                     | Recorded with correlation id and outcome                                                     |
| 17 Contract tests            | Stale elements marked STALE                                                                  |
| 18 Acceptance criteria       | Assistant wording changes for stale elements                                                 |
| Status                       | VERIFIED (per element); no separate endpoint                                                 |
| Existing implementation      | `context.controller.ts`                                                                      |

## API-B5 Resolve contextual references

| Item                         | Content                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-B5                                                                                                                                                  |
| 2 Purpose                    | Resolve contextual references                                                                                                                           |
| 3 Contract owner             | MOD-004, MOD-006                                                                                                                                        |
| 4 Method or existing pattern | Context routes resolve by id or exact code; several name matches return an ambiguous candidate list [V]; assistant adds POST /assistant/context/resolve |
| 5 Request schema             | {kind, text or id}                                                                                                                                      |
| 6 Response schema            | {match                                                                                                                                                  | candidates[] | notFound} |
| 7 Authentication             | Verified bearer token (existing guard)                                                                                                                  |
| 8 Authorization              | Per-kind permission                                                                                                                                     |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                                                                                    |
| 10 Input validation          | Closed schema; unknown fields refused                                                                                                                   |
| 11 Error responses           | NOT_FOUND, AMBIGUOUS; body as above                                                                                                                     |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                                                                                |
| 13 Idempotency               | Reads only                                                                                                                                              |
| 14 Pagination                | Candidates capped                                                                                                                                       |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                                                                                 |
| 16 Audit                     | Recorded with correlation id and outcome                                                                                                                |
| 17 Contract tests            | Never chooses among several matches                                                                                                                     |
| 18 Acceptance criteria       | Ambiguity cases return candidates                                                                                                                       |
| Status                       | VERIFIED (by id or exact code in context routes); PROPOSED (assistant-level)                                                                            |
| Existing implementation      | `context.controller.ts`                                                                                                                                 |

## API-C1 Intent processing

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-C1                                                                   |
| 2 Purpose                    | Intent processing                                                        |
| 3 Contract owner             | MOD-002                                                                  |
| 4 Method or existing pattern | Internal OP-002-1 inside a turn                                          |
| 5 Request schema             | turn, context, memory, passages                                          |
| 6 Response schema            | text and tool requests                                                   |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Internal; same session context                                           |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | MODEL_UNAVAILABLE, MALFORMED; body as above                              |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | n/a                                                                      |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Protocol parser tests incl. malformed [V exist]                          |
| 18 Acceptance criteria       | Malformed output yields plain text or refusal, never a tool call         |
| Status                       | PROPOSED (internal operation, no public route)                           |
| Existing implementation      | none                                                                     |

## API-C2 Contextual response generation

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-C2                                                                   |
| 2 Purpose                    | Contextual response generation                                           |
| 3 Contract owner             | MOD-002, MOD-007                                                         |
| 4 Method or existing pattern | Part of API-A2                                                           |
| 5 Request schema             | as API-A2                                                                |
| 6 Response schema            | as API-A2                                                                |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | as API-A2                                                                |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | ASSISTANT_UNAVAILABLE; body as above                                     |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | n/a                                                                      |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Stream completeness enforced [V]                                         |
| 18 Acceptance criteria       | Incomplete streams refused                                               |
| Status                       | VERIFIED (inside chat)                                                   |
| Existing implementation      | none                                                                     |

## API-C3 Knowledge retrieval

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-C3                                                                   |
| 2 Purpose                    | Knowledge retrieval                                                      |
| 3 Contract owner             | MOD-011                                                                  |
| 4 Method or existing pattern | Internal OP-011-1; optional GET /assistant/knowledge/search?q&limit      |
| 5 Request schema             | {question, language}                                                     |
| 6 Response schema            | {passages[] with source, version}                                        |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Verified token; source access                                            |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | NONE_FOUND, UNAVAILABLE; body as above                                   |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | n/a                                                                      |
| 14 Pagination                | limit                                                                    |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Unapproved, expired, cross-tenant probes return nothing                  |
| 18 Acceptance criteria       | Uncited answers count as failure                                         |
| Status                       | PROPOSED (mechanism undecided)                                           |
| Existing implementation      | none                                                                     |

## API-C4 Memory retrieval

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-C4                                                                   |
| 2 Purpose                    | Memory retrieval                                                         |
| 3 Contract owner             | MOD-012                                                                  |
| 4 Method or existing pattern | GET /assistant/memory                                                    |
| 5 Request schema             | none                                                                     |
| 6 Response schema            | {items[]}                                                                |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Verified token; own items                                                |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | FORBIDDEN, UNAVAILABLE; body as above                                    |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | n/a                                                                      |
| 14 Pagination                | limit and offset                                                         |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Isolation tests                                                          |
| 18 Acceptance criteria       | Own items only                                                           |
| Status                       | PROPOSED                                                                 |
| Existing implementation      | none                                                                     |

## API-C5 Memory updates

| Item                         | Content                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| 1 API identifier             | API-C5                                                                              |
| 2 Purpose                    | Memory updates                                                                      |
| 3 Contract owner             | MOD-012                                                                             |
| 4 Method or existing pattern | POST /assistant/memory, PATCH /assistant/memory/{id}, DELETE /assistant/memory/{id} |
| 5 Request schema             | {kind, key, value, consent}                                                         |
| 6 Response schema            | {memoryId, expiresAt}                                                               |
| 7 Authentication             | Verified bearer token (existing guard)                                              |
| 8 Authorization              | Verified token; own items                                                           |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                |
| 10 Input validation          | Closed schema; unknown fields refused                                               |
| 11 Error responses           | RESTRICTED_CONTENT, VALIDATION; body as above                                       |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back            |
| 13 Idempotency               | Idempotency-Key required for POST [V convention]                                    |
| 14 Pagination                | n/a                                                                                 |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                             |
| 16 Audit                     | Recorded with correlation id and outcome                                            |
| 17 Contract tests            | Restricted content refused; untrusted source refused                                |
| 18 Acceptance criteria       | Delete-all leaves nothing                                                           |
| Status                       | PROPOSED                                                                            |
| Existing implementation      | none                                                                                |

## API-C6 Recommendation retrieval

| Item                         | Content                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| 1 API identifier             | API-C6                                                                                 |
| 2 Purpose                    | Recommendation retrieval                                                               |
| 3 Contract owner             | MOD-014, M15                                                                           |
| 4 Method or existing pattern | GET /ai/recommendations, GET /ai/recommendations/:id                                   |
| 5 Request schema             | allow-listed filters                                                                   |
| 6 Response schema            | recommendation with payload hash, evidence, confidence, status [V `ai.recommendation`] |
| 7 Authentication             | Verified bearer token (existing guard)                                                 |
| 8 Authorization              | `ai.recommendation.view` [V]                                                           |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                   |
| 10 Input validation          | Closed schema; unknown fields refused                                                  |
| 11 Error responses           | NOT_FOUND, VALIDATION; body as above                                                   |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back               |
| 13 Idempotency               | Reads only                                                                             |
| 14 Pagination                | limit and offset                                                                       |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                |
| 16 Audit                     | Recorded with correlation id and outcome                                               |
| 17 Contract tests            | Existing suites                                                                        |
| 18 Acceptance criteria       | Visible only to permitted roles                                                        |
| Status                       | VERIFIED                                                                               |
| Existing implementation      | `ai.controller.ts`                                                                     |

## API-D1 Retrieve available tools

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-D1                                                                   |
| 2 Purpose                    | Retrieve available tools                                                 |
| 3 Contract owner             | MOD-008                                                                  |
| 4 Method or existing pattern | GET /assistant/tools                                                     |
| 5 Request schema             | none                                                                     |
| 6 Response schema            | {tools[] with name, version, class, tier, schema} filtered by role       |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Verified token; `ai.assistant.use`                                       |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | FORBIDDEN; body as above                                                 |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | n/a                                                                      |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Role-hidden tools absent                                                 |
| 18 Acceptance criteria       | Equals catalogue and browser executors (parity test)                     |
| Status                       | PROPOSED (tool list is a code constant [V `TOOLS`])                      |
| Existing implementation      | none                                                                     |

## API-D2 Validate tool request

| Item                         | Content                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-D2                                                                                                        |
| 2 Purpose                    | Validate tool request                                                                                         |
| 3 Contract owner             | MOD-009, MOD-010                                                                                              |
| 4 Method or existing pattern | POST /ai/actions/:id/dry-run, POST /ai/recommendations/:id/dry-run [V]; chat tools: POST /assistant/proposals |
| 5 Request schema             | {tool, arguments}                                                                                             |
| 6 Response schema            | {valid, displayRows, payloadHash, issues[]}                                                                   |
| 7 Authentication             | Verified bearer token (existing guard)                                                                        |
| 8 Authorization              | `ai.recommendation.view` (dry-run) [V]; tool permissions                                                      |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                                          |
| 10 Input validation          | Closed schema; unknown fields refused                                                                         |
| 11 Error responses           | VALIDATION, FORBIDDEN, PROHIBITED; body as above                                                              |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                                      |
| 13 Idempotency               | Dry-run has no effect; proposal creation keyed by request id                                                  |
| 14 Pagination                | n/a                                                                                                           |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                                       |
| 16 Audit                     | Recorded with correlation id and outcome                                                                      |
| 17 Contract tests            | Server-side schema and permission checks                                                                      |
| 18 Acceptance criteria       | Invalid arguments refused before any card is shown                                                            |
| Status                       | VERIFIED (registry actions dry-run); PROPOSED (chat tools)                                                    |
| Existing implementation      | `ai-actions.controller.ts`, `ai.controller.ts`                                                                |

## API-D3 Request action approval

| Item                         | Content                                                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-D3                                                                                                      |
| 2 Purpose                    | Request action approval                                                                                     |
| 3 Contract owner             | MOD-010                                                                                                     |
| 4 Method or existing pattern | Registry: approve step of `POST /ai/actions/:id/approve` [V]; chat: POST /assistant/proposals/{id}/approval |
| 5 Request schema             | {proposalId, confirmation}                                                                                  |
| 6 Response schema            | {approvalId, expiresAt}                                                                                     |
| 7 Authentication             | Verified bearer token (existing guard)                                                                      |
| 8 Authorization              | `ai.recommendation.decide` [V]; tool permissions                                                            |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                                        |
| 10 Input validation          | Closed schema; unknown fields refused                                                                       |
| 11 Error responses           | EXPIRED, TAMPERED, FORBIDDEN; body as above                                                                 |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                                    |
| 13 Idempotency               | Single use                                                                                                  |
| 14 Pagination                | n/a                                                                                                         |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                                     |
| 16 Audit                     | Recorded with correlation id and outcome                                                                    |
| 17 Contract tests            | Approval bound to tenant, actor, action, target, payload hash [V]                                           |
| 18 Acceptance criteria       | Altered payload or other actor fails                                                                        |
| Status                       | VERIFIED (registry); PROPOSED (chat)                                                                        |
| Existing implementation      | `ai-actions.controller.ts`                                                                                  |

## API-D4 Execute approved action

| Item                         | Content                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-D4                                                                                                                             |
| 2 Purpose                    | Execute approved action                                                                                                            |
| 3 Contract owner             | MOD-009                                                                                                                            |
| 4 Method or existing pattern | Registry: `POST /ai/actions/:id/execute`, `POST /ai/recommendations/:id/execute` [V]; chat: POST /assistant/proposals/{id}/execute |
| 5 Request schema             | {proposalId, approvalId}, header Idempotency-Key                                                                                   |
| 6 Response schema            | {result, verification}                                                                                                             |
| 7 Authentication             | Verified bearer token (existing guard)                                                                                             |
| 8 Authorization              | Tool permissions re-checked; approval verified                                                                                     |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                                                               |
| 10 Input validation          | Closed schema; unknown fields refused                                                                                              |
| 11 Error responses           | APPROVAL_INVALID, REJECTED, TIMEOUT, PARTIAL, IDEMPOTENCY_KEY_REUSED, IDEMPOTENCY_IN_PROGRESS; body as above                       |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                                                           |
| 13 Idempotency               | Required: Idempotency-Key 16-128 chars [V]                                                                                         |
| 14 Pagination                | n/a                                                                                                                                |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                                                            |
| 16 Audit                     | Recorded with correlation id and outcome                                                                                           |
| 17 Contract tests            | Replay returns first result with `Idempotent-Replay: true` [V]                                                                     |
| 18 Acceptance criteria       | Exactly one business effect; outcome re-read                                                                                       |
| Status                       | VERIFIED (registry); PROPOSED (chat, REQUIRES APPROVAL KC-01)                                                                      |
| Existing implementation      | `ai-actions.controller.ts`                                                                                                         |

## API-D5 Retrieve execution status

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-D5                                                                   |
| 2 Purpose                    | Retrieve execution status                                                |
| 3 Contract owner             | MOD-009                                                                  |
| 4 Method or existing pattern | GET /ai/actions/:id [V]; GET /assistant/proposals/{id}                   |
| 5 Request schema             | path id                                                                  |
| 6 Response schema            | {state, outcome, verification}                                           |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | `ai.recommendation.view` [V]                                             |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | NOT_FOUND; body as above                                                 |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Reads only                                                               |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | State from closed list                                                   |
| 18 Acceptance criteria       | Status equals stored state                                               |
| Status                       | VERIFIED (registry action); PROPOSED (proposal)                          |
| Existing implementation      | `ai-actions.controller.ts`                                               |

## API-D6 Cancel eligible execution

| Item                         | Content                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------ |
| 1 API identifier             | API-D6                                                                         |
| 2 Purpose                    | Cancel eligible execution                                                      |
| 3 Contract owner             | MOD-009, MOD-010                                                               |
| 4 Method or existing pattern | POST /assistant/proposals/{id}/cancel                                          |
| 5 Request schema             | path id                                                                        |
| 6 Response schema            | {state: CANCELLED}                                                             |
| 7 Authentication             | Verified bearer token (existing guard)                                         |
| 8 Authorization              | Owner of the proposal                                                          |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                           |
| 10 Input validation          | Closed schema; unknown fields refused                                          |
| 11 Error responses           | NOT_FOUND, TOO_LATE; body as above                                             |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back       |
| 13 Idempotency               | Idempotent                                                                     |
| 14 Pagination                | n/a                                                                            |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                        |
| 16 Audit                     | Recorded with correlation id and outcome                                       |
| 17 Contract tests            | Only before execution starts                                                   |
| 18 Acceptance criteria       | Cancelled proposal cannot execute                                              |
| Status                       | GAP (no cancel route for registry actions [V absence]); PROPOSED for proposals |
| Existing implementation      | none                                                                           |

## API-D7 Verify execution outcome

| Item                         | Content                                                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1 API identifier             | API-D7                                                                                                      |
| 2 Purpose                    | Verify execution outcome                                                                                    |
| 3 Contract owner             | MOD-009, MOD-015                                                                                            |
| 4 Method or existing pattern | Part of API-D4; POST /ai/recommendations/:id/outcome [V]                                                    |
| 5 Request schema             | {executionRef}                                                                                              |
| 6 Response schema            | {verified, recordSnapshot, differences[]}                                                                   |
| 7 Authentication             | Verified bearer token (existing guard)                                                                      |
| 8 Authorization              | `ai.recommendation.decide` [V] for outcome                                                                  |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                                        |
| 10 Input validation          | Closed schema; unknown fields refused                                                                       |
| 11 Error responses           | VERIFY_FAILED; body as above                                                                                |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back                                    |
| 13 Idempotency               | Idempotent                                                                                                  |
| 14 Pagination                | n/a                                                                                                         |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                                                     |
| 16 Audit                     | Recorded with correlation id and outcome                                                                    |
| 17 Contract tests            | Re-read through the owner endpoint                                                                          |
| 18 Acceptance criteria       | Success is reported only when the re-read matches                                                           |
| Status                       | VERIFIED (outcome recorded: `POST /ai/recommendations/:id/outcome`); PROPOSED (verification inside execute) |
| Existing implementation      | `ai.controller.ts`                                                                                          |

## API-E1 Retrieve approval status

| Item                         | Content                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| 1 API identifier             | API-E1                                                                              |
| 2 Purpose                    | Retrieve approval status                                                            |
| 3 Contract owner             | MOD-010                                                                             |
| 4 Method or existing pattern | GET /ai/actions/:id, GET /ai/recommendations/:id [V]; GET /assistant/proposals/{id} |
| 5 Request schema             | path id                                                                             |
| 6 Response schema            | {state, approver, expiresAt}                                                        |
| 7 Authentication             | Verified bearer token (existing guard)                                              |
| 8 Authorization              | `ai.recommendation.view` [V]                                                        |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                                |
| 10 Input validation          | Closed schema; unknown fields refused                                               |
| 11 Error responses           | NOT_FOUND; body as above                                                            |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back            |
| 13 Idempotency               | Reads only                                                                          |
| 14 Pagination                | n/a                                                                                 |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                             |
| 16 Audit                     | Recorded with correlation id and outcome                                            |
| 17 Contract tests            | Approver ids limited to permitted viewers                                           |
| 18 Acceptance criteria       | Equals stored approval                                                              |
| Status                       | VERIFIED (via action or recommendation); PROPOSED (proposal)                        |
| Existing implementation      | `ai-actions.controller.ts`                                                          |

## API-E2 Submit approval

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-E2                                                                   |
| 2 Purpose                    | Submit approval                                                          |
| 3 Contract owner             | MOD-010                                                                  |
| 4 Method or existing pattern | POST /ai/actions/:id/approve, POST /ai/recommendations/:id/approve [V]   |
| 5 Request schema             | {confirmation}                                                           |
| 6 Response schema            | {approved, nextApprover?}                                                |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | `ai.recommendation.decide` [V]; second-approver rules [V]                |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | FORBIDDEN, EXPIRED; body as above                                        |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Single use                                                               |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Second approver cannot be the requester                                  |
| 18 Acceptance criteria       | Rules unchanged                                                          |
| Status                       | VERIFIED                                                                 |
| Existing implementation      | `ai-actions.controller.ts`, `ai.controller.ts`                           |

## API-E3 Reject approval

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-E3                                                                   |
| 2 Purpose                    | Reject approval                                                          |
| 3 Contract owner             | MOD-010                                                                  |
| 4 Method or existing pattern | POST /ai/recommendations/:id/reject [V]                                  |
| 5 Request schema             | {reason}                                                                 |
| 6 Response schema            | {rejected}                                                               |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | `ai.recommendation.decide` [V]                                           |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | FORBIDDEN, NOT_FOUND; body as above                                      |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Idempotent                                                               |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Reason stored; no execution afterwards                                   |
| 18 Acceptance criteria       | Rejected cannot execute                                                  |
| Status                       | VERIFIED                                                                 |
| Existing implementation      | `ai.controller.ts`                                                       |

## API-E4 Revoke eligible approval

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-E4                                                                   |
| 2 Purpose                    | Revoke eligible approval                                                 |
| 3 Contract owner             | MOD-010                                                                  |
| 4 Method or existing pattern | POST /assistant/proposals/{id}/revoke                                    |
| 5 Request schema             | {reason}                                                                 |
| 6 Response schema            | {revoked}                                                                |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | Approver or administrator                                                |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | TOO_LATE, NOT_FOUND; body as above                                       |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Idempotent                                                               |
| 14 Pagination                | n/a                                                                      |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Only before execution; verification then fails                           |
| 18 Acceptance criteria       | Revoked approval cannot execute                                          |
| Status                       | GAP (no revoke route [V absence]); PROPOSED                              |
| Existing implementation      | none                                                                     |

## API-E5 Retrieve audit references

| Item                         | Content                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| 1 API identifier             | API-E5                                                                   |
| 2 Purpose                    | Retrieve audit references                                                |
| 3 Contract owner             | MOD-016                                                                  |
| 4 Method or existing pattern | GET /ai/audit, GET /ai/audit/summary [V]                                 |
| 5 Request schema             | allow-listed filters                                                     |
| 6 Response schema            | audit rows (tool, outcome, hashes, summary, correlation id)              |
| 7 Authentication             | Verified bearer token (existing guard)                                   |
| 8 Authorization              | `ai.audit.view` [V]                                                      |
| 9 Tenant validation          | Session tenant only; foreign ids behave as not found                     |
| 10 Input validation          | Closed schema; unknown fields refused                                    |
| 11 Error responses           | FORBIDDEN, VALIDATION; body as above                                     |
| 12 Timeout behaviour         | As common; a timed-out write is not retried and its outcome is read back |
| 13 Idempotency               | Reads only                                                               |
| 14 Pagination                | limit and offset                                                         |
| 15 Versioning                | `api/v1`; contract 1.0 at first release                                  |
| 16 Audit                     | Recorded with correlation id and outcome                                 |
| 17 Contract tests            | Access itself logged (proposed)                                          |
| 18 Acceptance criteria       | No conversation content returned                                         |
| Status                       | VERIFIED                                                                 |
| Existing implementation      | `ai.controller.ts`                                                       |

## Corrections (ACR-003, ACR-005)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

### Error code vocabulary (ACR-003, VF-06)

Codes are those of the platform error map (`apps/api/src/http.ts`, verified). The mapping is part of the contract; where a proposed code is not listed here, its row stays PROPOSED and no code may be introduced without a status mapping.

| Proposed code                                                                                                           | Use instead                                               | Status                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| APPROVAL_INVALID                                                                                                        | AI_APPROVAL_INVALID (409)                                 | Applied                                                                                             |
| MODEL_UNAVAILABLE                                                                                                       | ASSISTANT_UNAVAILABLE (502)                               | Applied                                                                                             |
| EXPIRED                                                                                                                 | RECOMMENDATION_EXPIRED (409) for recommendation approvals | Applied                                                                                             |
| VALIDATION                                                                                                              | VALIDATION_FAILED (400) for assistant APIs                | Applied; the platform also has VALIDATION (422), which business endpoints keep                      |
| TAMPERED                                                                                                                | AI_APPROVAL_INVALID (409)                                 | Applied as a candidate                                                                              |
| MALFORMED                                                                                                               | AI_PAYLOAD_INVALID (400)                                  | Applied as a candidate                                                                              |
| AMBIGUOUS, NONE_FOUND, PARTIAL, PROHIBITED, REJECTED, RESTRICTED_CONTENT, TIMEOUT, TOO_LATE, UNAVAILABLE, VERIFY_FAILED | none verified                                             | OPEN: each is mapped to an existing code or added with a status mapping when its API is implemented |

### One owner per API contract (ACR-005, VF-07)

Rule: the owner is the module that performs the operation; the others are consumers or hosts. Eleven contracts named more than one owner.

| API                                         | Single owner | Consumers or hosts (were co-owners)             |
| ------------------------------------------- | ------------ | ----------------------------------------------- |
| API-A1 Create session                       | MOD-006      | MOD-001                                         |
| API-A5 Cancel interaction                   | MOD-006      | MOD-001                                         |
| API-A6 Close session                        | MOD-006      | MOD-001                                         |
| API-B1 Retrieve authorized user context     | MOD-004      | MOD-006                                         |
| API-B2 Retrieve current application context | MOD-005      | MOD-006                                         |
| API-B5 Resolve contextual references        | MOD-004      | MOD-006                                         |
| API-C2 Contextual response generation       | MOD-002      | MOD-007                                         |
| API-C6 Recommendation retrieval             | MOD-014      | M15 (host of the existing recommendation store) |
| API-D2 Validate tool request                | MOD-009      | MOD-010                                         |
| API-D6 Cancel eligible execution            | MOD-009      | MOD-010                                         |
| API-D7 Verify execution outcome             | MOD-009      | MOD-015                                         |
