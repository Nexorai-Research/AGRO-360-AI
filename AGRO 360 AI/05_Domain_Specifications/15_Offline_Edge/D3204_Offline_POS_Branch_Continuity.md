# D3204 — Offline POS & Branch Continuity

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for product/finance review. Depends on D3201 policy confirmation. Not approved. |
| Owner / reviewers | Product owner (owner); Finance owner, Inventory lead, Security owner, QA lead |
| Sources | D3201–D3203, D2706–D2708; UC-274, 391 |
| Depends on | D3201–D3203; D2706–D2708 |
| Required before | Offline POS (R8) |

## 1. Scope
How a branch keeps selling when connectivity to the central service is lost: allowed sale types, limits, local numbering, local stock handling, payments, printing, shift/day-end, reconnection and reconciliation, and fallback when even the local runtime fails.

## 2. Operating states
ONLINE → DEGRADED (slow/intermittent) → OFFLINE → SYNCING → CONFLICT/NEEDS_REVIEW → RECOVERY. The POS header shows state, unsynced count/value and last sync time. State changes are logged.

## 3. Offline sale rules
1. Allowed: cash and manual UPI/card-slip tenders; credit only if D3201 allows. Value caps per sale/session/device apply; exceeding a cap blocks with message.
2. Stock: sale draws from last synced balance minus local sales since sync; FEFO on cached batches; expired/quarantined batches excluded using cached status; negative local stock not allowed.
3. Prices/taxes from the cached, versioned set; stale-cache limit blocks sales when exceeded; the rule/price versions are stored on the sale.
4. Compliance: sale of regulated products offline only if D3201/D3103 permit; otherwise blocked with reason. Licence validity cache has its own freshness limit.
5. Numbering: invoice number from the device's pre-allocated block of the branch series; block exhaustion warns early and blocks at zero; unused numbers at reconnect are reported (policy for unused/voided numbers per tax advisor).
6. Customer: quick-add allowed; existing customers from cache; credit status shown as last known.
7. Printing: local print queue; reprint marked as copy; PDF/e-mail/WhatsApp sharing deferred until online.
8. Returns/cancellations: restricted per D3201.
9. Shift: open/close works offline; cash expected vs counted computed locally; day-end close completes only after sync of all devices in the branch.

## 4. Multi-device branch
Each device has its own number block and local sequence; stock conflicts between devices resolved at sync as exceptions (D3203). Optionally a branch hub device (LAN) coordinates stock reservations — a design alternative requiring ADR; default is independent devices.

## 5. Reconnection
Automatic sync starts in order: push journal → apply results → pull deltas → reconcile totals (documents, cash, stock) → clear OFFLINE state. Rejected/adjusted sales appear in a "needs attention" list for the branch manager with guided actions. Day-end close blocked until the list is cleared or waived by authorised role.

## 6. Fallback below the offline POS
If the local runtime fails: manual paper billing procedure with pre-printed numbered books (outside system), later entered via an approved back-entry flow with reason codes, authorisation and audit; guidance in the continuity plan (D3603/D3205). Back-entry documents are flagged and cannot reuse system numbers.

## 7. Reconciliation
Per day and device: count/total of offline invoices, tenders, cash vs server results; variances raise exceptions (D2713 style); report for owner: number of offline sales, value, rejected %, time offline.

## 8. Security and fraud controls
Offline roles limited; caps; periodic forced sync; device clock checks; journal hash chain; alerts on unusual offline discounts/cancellations at sync; remote revoke.

## 9. Tests
Cap enforcement; stale-cache blocks; number block exhaustion; FEFO offline; regulated-product block; two devices selling the last unit; power loss mid-sale; reconnect with rejected sales; day-end gating; manual back-entry flow; shift cash reconciliation offline.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3204-OD-01 | Caps and limits values | Product + Finance |
| D3204-OD-02 | Hub-device alternative | Architect |
| D3204-OD-03 | Unused/voided number block policy | Tax advisor |
| D3204-OD-04 | Manual paper fallback procedure and legal acceptability | Legal + Tax advisor |

## 11. Acceptance criteria
- AC-D3204-01: A branch can sell within limits for the maximum offline period and reconcile without manual database work.
- AC-D3204-02: Rejected/adjusted sales are fully traceable and never silently deleted.
- AC-D3204-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
