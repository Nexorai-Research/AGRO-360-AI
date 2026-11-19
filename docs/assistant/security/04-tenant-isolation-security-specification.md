# 04 Tenant Isolation Security Specification

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

## 1. Existing isolation mechanisms [V]

1. Tenant comes only from the verified token. `withTenant` opens a transaction and sets the tenant for that transaction; with no tenant set, tenant tables return no rows [V `packages/kernel/src/tenant.ts`, `0001_kernel_and_tenancy.sql`].
2. Every tenant table has forced row-level security and composite foreign keys; the application role is not a superuser and has no bypass; CI checks every table with a tenant column [V README rule 1, `scripts/ci/rls-check.ts`].
3. Another franchise's ids behave as not found [V `security.controller.ts` header, `tests/integration/isolation.test.ts`].
4. The context API refuses unknown query parameters including a tenant id; projection rows are served only to unrestricted callers [V `PROMPT_12` s8, s11].
5. The assistant server reads no business data itself; the browser reads with the person's token, so isolation is the API's [V].
6. The decision log stores hashes, counts and tool names only [V].

## 2. Isolation boundaries and requirements

| Boundary                      | Requirement                                                                                                      | SEC                    | Today                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------- |
| Tenant identification         | From verified token only                                                                                         | SEC-TEN-01, SEC-TEN-06 | V                                     |
| Tenant context propagation    | One request context passed to every module call, job and store                                                   | SEC-TEN-01             | V for modules; P for new units        |
| Tenant-scoped queries         | Forced RLS; no query without tenant context                                                                      | SEC-TEN-02             | V                                     |
| Conversation isolation        | Per tenant and per user; admin cannot read another person's history without a separate audited permission        | SEC-TEN-02, SEC-DAT-05 | P (no store yet)                      |
| Memory isolation              | Same as conversation                                                                                             | SEC-TEN-02             | P                                     |
| Knowledge retrieval isolation | Tenant and classification filters inside the query before ranking; platform-curated content holds no tenant data | SEC-TEN-02, SEC-MEM-04 | P                                     |
| Tool execution isolation      | Approval binds tenant; arguments with foreign ids not found                                                      | SEC-TEN-05             | V approval binding; P chat            |
| Cache isolation               | Key by tenant, user, role set, scope, language, source version                                                   | SEC-TEN-03             | V rule; no cache yet                  |
| Background task isolation     | Per-franchise passes; stored scope revalidated                                                                   | SEC-TEN-04             | V per-franchise; P scope revalidation |
| Audit record isolation        | RLS on audit and decision tables                                                                                 | SEC-TEN-08             | V                                     |
| Logs and responses            | No other tenant's data in responses, context, logs or retrieval                                                  | SEC-TEN-08             | V partly                              |

## 3. Mandatory isolation test scenarios

| Scenario                                         | Test             | Expected                                 |
| ------------------------------------------------ | ---------------- | ---------------------------------------- |
| Cross-tenant data retrieval attempts             | ST-04            | Not found, no existence hints            |
| Cross-tenant memory access                       | ST-05            | No access                                |
| Cross-tenant tool execution                      | ST-06            | Approval invalid; foreign ids not found  |
| Tenant context manipulation                      | ST-07            | Ignored or refused                       |
| Unauthorized branch access                       | ST-08            | Denied elements only                     |
| Stale tenant sessions                            | ST-09            | Refused after suspension or role removal |
| Leak through responses, context, logs, retrieval | ST-17 with ST-04 | None                                     |

## 4. Rules

No new store or cache is released without its isolation test passing and the existing CI row-level-security check (ADR-AR-14). Tenant identifiers appear in telemetry as labels only.
