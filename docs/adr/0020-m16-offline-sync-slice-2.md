# ADR 0020 - M16 slice 2: offline work and sync

Status: proposed. Branch 76-m16-integration-portals-reliability. Source: UC-274, 275, 391..396, 408, 409, 410, 419; features SRC-254 (offline-first billing, HIGH risk, MONEY and OFFLINE tags), AG-391..396; the M16 invariant "no last-write-wins for money or stock".

## Context

A franchise counter must be able to keep selling when the network drops, and every sale made that way must end up in the books exactly as an online sale would, once. The open decisions of the pack (offline store, device authentication offline) are taken here with defaults the owner can change, in the same way ADR 0018 did for M15.

## Decision

1. **Operations, not replicated rows.** A device sends operations (`SALE_INVOICE`, `CUSTOMER_CREATE`), each with its own id, a sequence number and the time it was made. The server applies each through the owning module's own command; it never merges rows. This is what keeps the stock and money invariants: an offline sale goes through the same checks (stock, licence, payment mode, credit, period) as an online sale.
2. **Exactly once.** The inbox table is unique on (franchise, device, operation id). A resend returns the stored answer; the same id with different contents is refused. The sales idempotency key of an offline sale is `offline-<operation id>`, so even if the sync tables were lost the invoice cannot be booked twice.
3. **A refusal is a conflict, not a loss.** If the module refuses because the server state differs (stock sold meanwhile, a closed period, a duplicate mobile number), the operation becomes a CONFLICT with a reason; a person with `integration.sync.manage` retries it (after fixing the cause) or discards it with a written reason. An operation that can never succeed as sent (invalid, forbidden, unknown kind) is REJECTED and the device corrects it by writing a new operation. A kind registered SERVER_WINS is dropped with its reason; money and stock kinds are never SERVER_WINS.
4. **Per-operation savepoints.** One failing operation does not undo the others in the same push. Operations are applied in the sequence order the device wrote them, whatever order they arrived in.
5. **Offline authentication.** The server signs a grant (Ed25519: person, device, hash of the rights, expiry). The device refuses to work past the expiry; at sync every operation is applied under the person's current permissions. The grace period is a franchise setting (default 72 hours). The signing key is derived from `INTEGRATION_SECRET`; the public key is served in `/sync/config`.
6. **Version gate.** A franchise-level minimum app version; an older or unreported version gets 426 before any data is touched.
7. **Reference data to devices** comes as a change feed with a cursor of (time as text with microseconds, id). A JavaScript date would round the time and the last row would return for ever; the cursor is the database's own text.
8. **Signed releases** are platform-wide (no tenant column, written only by the platform connection, read by every franchise).
9. **The client core is plain JavaScript behind a storage port**: journal, sync loop, encryption, grant and release checks, service-worker policy. It runs on a Map in tests and on IndexedDB in the browser. PWA: a manifest and a service worker that caches only the app's own files (never the API, other origins or non-GET), because business data belongs in the encrypted local store.
10. **Permissions** `integration.sync.use` (cashier, inventory keeper, field officer, branch manager, franchise admin) and `integration.sync.manage` (branch manager, franchise admin); `platform.release.manage` for the platform operator.

## Consequences and limits

- A retry by a manager books the sale under the manager's name and the retry day, not the cashier's and the original day; the original time stays on the operation (CR-83).
- The IndexedDB adapter, the service worker and the install experience have not been run in a real browser (CR-84). The billing screen is still online-only: nothing in the UI calls the journal yet.
- Only two operation kinds exist; further kinds (stock count, attendance, field visit) are added by registering an applier with its permission and conflict policy.
- Changing `INTEGRATION_SECRET` changes the signing key: every device has to fetch the new public key while online.
