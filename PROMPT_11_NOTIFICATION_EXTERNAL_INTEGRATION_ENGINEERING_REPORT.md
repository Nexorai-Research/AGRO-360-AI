# PROMPT 11 — Notification & External Integration Engineering: Report

Status: **CONDITIONALLY ACCEPTED** (core slice only; see section 20 for what was not done).

## 1. Executive summary

The owner approved the **core slice**: notification lifecycle (WP-11-01/02), templates (WP-11-05), provider abstraction (WP-11-04) and queue/delivery reliability (WP-11-07), plus migration `0076` and running the tests on the local disposable PostgreSQL. Everything else in the prompt was deliberately left out of this change.

What changed in behaviour: M14 now claims a message before calling the provider (so two workers cannot send it twice), writes one append-only row per delivery attempt, classifies failures (permanent / transient / unknown), backs off exponentially, never retries an unknown outcome by itself, recovers messages stranded by a dead worker, expires and cancels messages, and renders text from versioned templates. Delivery stays **at least once**; exactly-once is not claimed.

## 2. Repository baseline

- Branch `88-notification-external-integration-engineering`, HEAD `981e1c7`; the only pre-existing change was the untracked `docs/USE_CASE_CHECKLIST.md`, which was not touched.
- M14 before: customer-only SMS/WhatsApp outbox with consent, quiet hours, opt-out, dedupe and a mock sender. M16 before: webhooks (HMAC, 5-minute replay window, backoff, DEAD state, rotation), connectors, payments, inbound events, API keys. Outbox relay to BullMQ with deterministic job ids.
- No new dependency or vendor was added. Module DAG unchanged (M14 still imports only M02, M08).

## 3. Approved scope and change budget

| WP                  | Approved | Done                                                  |
| ------------------- | -------- | ----------------------------------------------------- |
| 11-01/02 lifecycle  | yes      | yes                                                   |
| 11-04 provider port | yes      | yes (mock only)                                       |
| 11-05 templates     | yes      | yes (domain + application + admin routes)             |
| 11-07 reliability   | yes      | yes (scheduler uses it; no new BullMQ consumer)       |
| 11-03, 11-06, 11-08 | no       | not done                                              |
| 11-09, 11-10, 11-11 | no       | not done                                              |
| 11-12, 11-13        | no       | partly covered by tests (isolation); metrics not done |

## 4. Files

Created: `database/migrations/0076_m14_notification_core.sql`, `modules/comms/src/domain/delivery.ts`, `modules/comms/src/domain/template.ts`, `modules/comms/src/application/templates.ts`, `tests/unit/comms-notification-core.test.ts`, `tests/integration/p11-notification-core.test.ts`, this report.
Modified: `modules/comms/src/application/outbox.ts`, `modules/comms/src/application/mock-sender.ts`, `modules/comms/src/public/index.ts`, `apps/api/src/scheduler.ts`, `apps/api/src/portal.controller.ts`.
Deleted: none. Nothing committed or pushed.

## 5. Notification domain status

Lifecycle of `comms.message.status`: `QUEUED → PROCESSING → SENT | QUEUED (retry) | FAILED | UNKNOWN`, and `QUEUED → SUPPRESSED | CANCELLED | EXPIRED`. `SENT` means the provider accepted it; receipt stays in `delivery_status`. The existing states keep their meaning (additive constraint change). `DELIVERED`, `RETRY_SCHEDULED` and `DEAD_LETTERED` are not separate states: a retry is `QUEUED` with a later `not_before`, and a dead letter is `FAILED` with `failure_class` `EXHAUSTED` or `PERMANENT`.

## 6. Channels and providers

`MessageSender` now carries a provider name and an `idempotencyKey` (the message id, identical on every attempt), and adapters may throw `ProviderError` with a class. The mock honours the key like a real gateway. Test suffixes: `8881` permanent, `8882` transient, `8883` unknown. **No real provider exists**; email recipients, in-app notifications, delivery-receipt callbacks and WhatsApp template rules are not implemented. Provider capability differences are not modelled yet.

## 7. Templates and preferences

`comms.template` plus immutable `comms.template_version`. Rendering is a single pass of `{{name}}` substitution (nothing executed), a required variable that is missing, an undeclared value or a value over 200 characters is refused before the message is queued, control characters are stripped, the template purpose must match the message purpose, and each message stores `template_version_id`. Create/publish/retire are audited. Preferences and consent were not changed (existing enforcement is retained and re-checked at claim time). Per-tenant timezone for quiet hours is **not** done (still IST).

## 8. Queue and delivery reliability

- Claim is committed before the provider call (`dispatchReliable`); `FOR UPDATE SKIP LOCKED` prevents two workers taking one message.
- Failure classes: permanent → `FAILED`; transient → retry after 10 min, 20, 40 … (cap 6 h, provider `Retry-After` honoured), `FAILED/EXHAUSTED` after 3 attempts; unknown (including a provider that does not answer within 15 s) → `UNKNOWN`, never retried automatically.
- `recoverStaleClaims` moves claims older than 5 minutes to `UNKNOWN`; `resolveUnknown` lets an operator choose RETRY / MARK_SENT / FAIL with a mandatory, audited note.
- Error text stored on a message or attempt has digit runs of 8 or more replaced, so a phone number is not kept.
- The scheduler now calls `recoverStaleClaims` and `dispatchReliable`, and the provider is called with no database transaction open. `dispatchQueued` (in-transaction) remains for the admin API and existing tests.
- Not done: a BullMQ consumer for notifications, Redis-outage handling, provider/tenant/recipient rate limits, graceful-shutdown handling in a notification worker.

## 9–11. Webhooks, external connectors, credentials

Not part of this change. Inspection only: M16 already has HMAC signing, replay tolerance, backoff and a literal-IP SSRF check; the DNS-resolution and redirect behaviour of the HTTP sender was **not tested** here. Per-tenant provider credentials and a secret store for M14 do not exist yet.

## 12. Tenant-isolation evidence

The new tables use `shared.apply_tenant_rls` (forced RLS) with composite foreign keys. Test: another franchise sees no templates, messages or attempts, cannot cancel the other's message, and may reuse a template key.

## 13. Observability

Per-attempt history (provider, outcome, class, latency, provider reference) and audit records exist. Metrics, queue-depth and backlog views are **not implemented**.

## 14. Test commands and verified outcomes

Run on the disposable cluster `agro360-pgtest` (127.0.0.1:55433) using the documented guard variables; the development database was not used.

- `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run docs:check`, `node scripts/ci/standards.ts` — pass.
- `tests/unit/comms-notification-core.test.ts` — 6 of 6 pass.
- `tests/integration/p11-notification-core.test.ts` — 10 of 10 pass.
- Full `npm test` (1444 tests): the first run had 1 failure (the existing `m14-mock-provider` test collided with my first choice of mock phone suffixes; fixed by moving them to `888x`). The full suite was then re-run: **1444 of 1444 pass**. After that, one more small change was made (the weekly cap now also counts `PROCESSING` and `UNKNOWN` messages); the comms tests (`p11`, `m14`, `m08`, `m09`) were re-run after it, 19 of 19 pass, but the **full suite was not run again after that last change**.

## 15. Failure-recovery evidence

Covered by integration tests: duplicate workers, provider timeout, worker crash (stale claim), retry exhaustion, permanent refusal, unknown outcome and its operator resolution, expiry, cancellation, consent withdrawn after queueing. Not covered: Redis interruption, provider throttling via real provider, BullMQ job recovery.

## 16. Architecture conformance

Architecture tests pass; M14 imports only its allowed modules. The new tables are in the `comms` schema only.

## 17. Safety gates

G0 pass; G1 pass (budget approved by the owner); G2 pass; G3 pass; G4 partial (no new endpoints, so no new authorization surface); G5 pass (mock only, no real communication); G6 pass (additive migration, local disposable cluster only); G7 partial (see section 14); G8 pending review of the final diff.

## 18. Unresolved dependencies

Choice of a real SMS/WhatsApp/email provider, template approval rules per provider, legal review of consent and transactional-versus-marketing policy, a secret store for provider credentials.

## 19. Residual risks

1. A message already `UNKNOWN` needs an operator; the API routes exist (`POST /crm/comms/messages/:id/resolve`, `/cancel`, `GET .../attempts`, templates under `/crm/comms/templates`, all under `crm.greeting.manage`), but there is no screen yet.
2. Mock-only: nothing proves behaviour against a real gateway, including its idempotency support.
3. Quiet hours are fixed to IST.
4. The scheduler is in the API process; a multi-instance deployment relies on the row claim, which is sound, but has not been load tested.

## 20. Deferred work

In-app notifications and delivery-receipt callbacks (11-03), preferences and per-tenant timezone, rate limits and scheduling quotas (11-06/08), webhook and SSRF hardening tests (11-09), external connectors and credential management (11-10/11), metrics and operational views (11-13), a BullMQ notification consumer.

## 21. Final acceptance recommendation

**CONDITIONALLY ACCEPTED** for the approved core slice, on the condition that the deferred work above is scheduled before any real provider is activated.
