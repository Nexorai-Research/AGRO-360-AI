# ADR 0002 - Platform foundation before business modules

Status: Accepted (implementation decision, R0). Refines SAD V3.0 §8.5 (outbox), §10 (identity and authorization), §13 (observability).

## Context

Business modules (inventory, sales, finance, ...) must not each invent authentication, authorization, event delivery, error shape or tracing. The foundation below exists first so that every module is built on the same rules.

## Decisions

1. **Authentication** (`packages/auth`): JWT bearer tokens verified with `jose` against the Keycloak JWKS. Issuer, audience and algorithm (RS256/ES256/PS256, never `none`) are enforced. The failure message never reveals why a token was rejected. Tenant identity comes **only** from the verified `tid` claim (AB-02); a tenant-less token is accepted only for platform staff and can never obtain a tenant request context.
2. **Authorization** (`packages/authz`): pure, framework-free `decide(subject, permission, resource)`: default deny, then tenant boundary, then branch scope. Platform staff may use only `platform.*` permissions. Maker-checker helper (INV-07). Role -> permission map starts with platform permissions only; modules register theirs when implemented.
3. **API shell** (`apps/api`, NestJS): global guard that authenticates every route unless marked `@Public()`, and **refuses any authenticated route that declares no `@RequirePermission`** (default deny at the framework level). One RFC 7807-style error shape; internal errors never leak messages or stacks. Correlation id accepted only if a safe token, otherwise generated. Base path `/api/v1` (ADR-C1); OpenAPI at `/api/v1/openapi.json`. Only `health/live`, `health/ready` and `me` exist; no business endpoints.
4. **Outbox relay** (`packages/outbox`, `apps/worker`): at-least-once delivery, ordered per `(tenant, ordering_key)`, safe with concurrent relays (`FOR UPDATE SKIP LOCKED` plus an "earlier unpublished message exists" guard), exponential backoff, parking of poison messages (`dead_at`) after `maxAttempts`. The relay uses a dedicated role `agro_relay` with `BYPASSRLS` but privileges **only** on `shared.outbox_message` (SELECT, UPDATE); the API role is not widened. Queue publish is idempotent (`jobId = tenant_id + "_" + id`; BullMQ forbids `:`).
5. **Observability** (`packages/observability`): OpenTelemetry tracing over OTLP/HTTP (no-op when no endpoint is configured), structured JSON logs with secret redaction, correlation ids.
6. **Typechecking**: `apps/api` has its own tsconfig (legacy decorators and metadata for NestJS); everything else keeps `erasableSyntaxOnly`. API tests live in `apps/api/test` for that reason.

## Consequences

- The `agro_relay` credential is a separate secret in every environment (dev: `agro_relay_dev`, set by `env:seed`; other environments set their own, never the dev one).
- A message that exhausts its attempts is parked, not deleted, and stops blocking later messages of its key. An operator alert/dashboard for `dead_at IS NOT NULL` is required before production (observability slice).
- OpenTelemetry packages are pinned to a mutually compatible set (api 1.9.1, sdk 2.12.0, exporter 0.223.0); upgrade them together.
- **Idempotency** (`apps/api/src/idempotency.ts`): every state-changing endpoint must call `runIdempotent()`; the `Idempotency-Key` header is mandatory and bounded, the request hash is order-independent, a reused key with a different request is rejected (422), a concurrent duplicate runs the work exactly once, and a failed attempt leaves no key behind.
- **Rate limiting** is an in-memory fixed window per client (429 + `Retry-After`, 300/min default). It is correct for one API instance; with several instances the store must move to Redis before production.
- **PgBouncer spike #21 passed**: 120 concurrent transactions of two tenants through a 2-connection transaction pool showed no cross-tenant visibility and no context leaking out of a transaction (`tests/integration/pgbouncer.test.ts`; skipped automatically when PgBouncer is not running, e.g. CI). Because the tenant is set with `set_config(..., true)` (transaction-local), transaction pooling is safe. Session-level `SET` must never be used.
- Not in this foundation (arrive with their slices): dead-message alerting, audit-event read API, outbound webhooks, file upload endpoints.
