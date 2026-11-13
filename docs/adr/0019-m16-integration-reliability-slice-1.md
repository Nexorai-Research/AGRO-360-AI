# ADR 0019 - M16 Integration, Portals & Platform Reliability, slice 1 (reliability foundation)

Status: proposed. Branch 76-m16-integration-portals-reliability. Source: M16 module pack (39 use cases), D3401, D3402, D3404, D3405, S04, Doc 06, Doc 24, Doc 28, UC-271..280 refined specification V1.1.

## Context

M16 owns 39 use cases and five open design decisions that need an owner (payment provider, offline store, partner identity pool, desktop shell, first connectors). Other modules also wait for it: the scheduler and job history (CR-022, CR-37, CR-56, CR-61, CR-62, CR-69, CR-74), webhooks and the public API. The use cases that need no outside decision, and that the rest build on, are the reliability ones. So slice 1 builds those first, and leaves the decision-bound ones (payments, offline, portals, hardware) for later slices, written down in `docs/modules/M16-status.md` rather than faked.

## Decision

1. **M16 is a consumer module.** `allowedImports.M16 = []` stays; the core never calls it (`consumersNeverCalledByCore`). It writes only to schema `integration` (and cleans `shared.idempotency_record` for the retention class). Anything it needs from another module (anonymise a customer, what a customer owes, a customer's existence) is a function the API layer passes in. The public API calls the other modules' public read functions from the API layer, as the M13 and M15 controllers do.
2. **One job runner.** `runTenantJob` decides (franchise ACTIVE, job not switched off, due, not already running), records the run, runs the work in its own transaction, records the result. The franchise timer and "run now" both use it. A run that did nothing and is marked `quiet` leaves no history row. The existing franchise pass became the `crm.pass` job; the timer still paces it (`ignoreInterval`), so the behaviour of the old pass is unchanged apart from being recorded and skippable.
3. **Secrets are derived or hashed, never stored.** API key: SHA-256 of the whole key, shown once, the franchise id inside the key so the lookup runs under row-level security. Webhook signing secret: HMAC of the server secret with the subscription id and a version. Backup key: HMAC of the server secret with the franchise id. The server secret is `INTEGRATION_SECRET` (32+ characters); without it webhooks and backups answer 503 and their jobs do not run. Rotating the server secret invalidates every derived secret: it needs a planned re-issue (documented in the runbook), not a quiet change.
4. **Webhooks are fed from the outbox**, the same events the relay publishes, through a second consumer (`shared.processed_event`, consumer "webhooks"), so no module has to call M16. Event names are the system's own PascalCase names; the friendly names of the specification (invoice.finalized, ...) are aliases. Personal fields are removed from the payload by key name, at every depth.
5. **A backup is a franchise's rows read under row-level security** into an NDJSON file, gzip, AES-256-GCM, with a manifest of row counts. Verification re-reads the file and compares it with the manifest; restore is a separate function that writes into an empty database as a role allowed to switch foreign-key triggers off, skipping generated columns. Whole-database backup, WAL archiving and point-in-time recovery are infrastructure and are in the runbook, not in the application.
6. **Health is sampled, not computed on read.** Each pass stores one yes/no sample per service per franchise; the SLO is the share of good samples in the window against the franchise's own target. No data is shown as "no data", never as 100 percent.
7. **Integrity checks only read.** A finding is one open row per check and subject. The platform never repairs data.
8. **Retention is for operational records only.** Accounting, stock, tax and audit records are not in any schedule. A person's data is anonymised by the owning module through a deletion request that needs two people.
9. **Permissions** `integration.<resource>.<verb>` (directory `integration` is already mapped to M16): job.view, job.manage, apikey.manage, webhook.manage, health.view, health.manage, backup.manage, retention.manage, idempotency.view. The franchise admin holds all; branch manager and accountant hold health.view.
10. **Metrics** are in process and in the Prometheus text format at `/ops/metrics`, behind a bearer token that must be configured (`METRICS_TOKEN`); without it the route is 404. Labels are fixed values only.

## Consequences and limits (also in the conformance register)

- The rate limiter counts in memory per API instance (CR-79). The webhook sender cannot pin the resolved address (CR-80). Backups are consistent per table, not across tables, and are built in memory (CR-81). The IP allowlist sees the proxy address unless `trust proxy` is set. Job passes still run inside the API process (CR-56).
- The migration grants the application role DELETE on `shared.idempotency_record` for the retention purge; the purge deletes only COMPLETED keys older than the franchise's period.
- No web screens in slice 1; everything is API and is covered by HTTP tests.

## Not in slice 1

Payments and UPI (UC-271), offline and sync (UC-274, 391-396, 408, 409, 275), import wizard (UC-277), connector framework and adapters (UC-412, 416-419, 425), hardware (UC-G15, G18), portals (UC-411, 413, 414, 415), workflow builder (UC-G20), signed updates (UC-410), security hardening review (UC-280).
