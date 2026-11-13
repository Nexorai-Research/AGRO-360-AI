# ADR 0021 - M16 slice 3: connector framework, payments, feeds, assisted tasks, import wizard, devices

Status: proposed. Branch 76-m16-integration-portals-reliability. Source: D3401, D3402, D3404, D3405, UC-271, 277, 412, 416..419, 425, UC-G15, UC-G18, Doc 24.

## Context

D3401 says every outside system sits behind an adapter, no integration is promised until the provider's terms, sandbox and data rights are verified, and where no API exists the product offers a controlled file or an operator-assisted workflow. No payment provider, manufacturer API, government API or label vendor is contracted (D3401-OD-01, D3402-OD-01). So this slice builds the framework and the reference adapters, and everything that can be done without a contract, and says plainly what is a simulator.

## Decision

1. **A manifest per connector** (operations, auth type, rate limit, timeout, attempts, idempotency, webhook events, support owner, data residency, whether it stays inside this system). The catalogue shows it with the certification result; a PRODUCTION connection needs a certified connector.
2. **One governed call.** `callConnector` refuses before calling (connection not active, operation not switched on, circuit open, rate limit), is idempotent on (connection, operation, key) so a repeat never reaches the provider twice, sends a deterministic provider reference (so a provider that did process it recognises a retry), retries only failures marked retryable with doubling waits and jitter, records a timeout as UNKNOWN and never retries it blindly, and opens a circuit for 1, 2, 4 ... 15 minutes after 5 failures in a row. A permanent refusal does not count against the provider. A DEAD or UNKNOWN run is replayed by a person with the same reference.
3. **Certification is a function, not a promise.** `certify` runs 7 scenarios against a harness that can misbehave (success, one transient failure, outage, timeout, refusal, the same call twice processed once, complete manifest). A real adapter must pass the same suite. The result is recorded platform-wide by the operator.
4. **Credentials are references.** A connection holds the name of a vault entry, never a secret; a configuration key that looks like a secret is refused. Inbound webhook secrets are derived from `INTEGRATION_SECRET` and the connection id, shown once, rotated by version.
5. **Inbound messages**: verified over the RAW body, within a 5-minute window, stored once per provider event id (a repeat is acknowledged and ignored), then processed; an event that refers to something unknown is QUARANTINED for a person, never dropped; a processing failure leaves it RECEIVED to be retried. All refusals look the same to the sender.
6. **Payments** move money only at the provider. A request is idempotent on the caller's key; the amount that arrives must equal the amount asked (otherwise held); CAPTURED is final; EXPIRED and CANCELLED may still become CAPTURED because money can arrive late; refunds need a second person and never exceed the capture; settlements are imported and matched (MATCHED, AMOUNT_MISMATCH, FEE_DIFFERENCE, MISSING_IN_SYSTEM) and captured payments with no payout after 3 days are listed. A static UPI QR with manual confirmation is the no-gateway option. The ledger is not touched here (CR-85).
7. **Catalogue feeds are proposals.** Matching is exact (barcode, code, name); ambiguity goes to a person; regulated attributes need `product.regulated` too; the applier changes only what is safe (name) or drafts a price line, and lists the rest as manual.
8. **A portal with no API is a task**, with a checklist and evidence; the database also refuses a DONE task without evidence.
9. **The import wizard drives the existing importers** (it adds the plan, order, session record and permissions, not another parser).
10. **Devices**: readings and label prices are records; a device never changes stock or money. A trade scale needs a certificate that is in date. Units convert exactly within mass or volume only. A label that confirms a different price is a MISMATCH for a person.
11. **Permissions** `integration.connector.manage`, `payment.use`, `payment.manage`, `feed.manage`, `task.manage`, `import.manage`, `device.manage`, `device.use`.

## Limits

The sandbox gateway is process-local state (a restart forgets it); the label gateway is the same simulator; the Tally and GST adapters hand over files or tasks and do not file anything; no browser code reads a real scale.

## Addendum (migration 0070): finishing the partial use cases

- **Rate limit counters in the database** (`integration.rate_window`, one atomic upsert per key and minute) so the public API's allowance is one number across API instances.
- **Alerts** (`integration.alert`): raised from facts the platform already records, one open alert per kind and subject, closed by themselves, each new one also an `AlertRaised` event.
- **Platform operator view**: `integration.platform_status()` is a `SECURITY DEFINER` function that returns counts only; the platform connection is granted EXECUTE on it and still reads no franchise table (tested). `integration.infra_backup_report` holds the whole-database backup reports that `scripts/ops/report-backup.ts` posts; `infra/backup/` carries the pgBackRest, WAL-archiving and cron starting points.
- **Error tracking**: unhandled 5xx are posted, without query string, ids or message text, to `ERROR_WEBHOOK_URL`, at most one per 10 seconds.
- **Payments**: `payment_intent.branch_id`; a captured CUSTOMER_DUES payment posts the M09 receipt in the same transaction, and a receipt that cannot be posted is written on the payment instead of undoing the capture.
- **Scale protocol** for Web Serial in `apps/web/src/offline/scale-protocol.js`.
