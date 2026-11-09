# D3201 — Offline Capability & Finality Policy

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored policy framework and proposed defaults (ADR-A10: approved pending finance/security/legal review). Finality by jurisdiction is a legal decision. Not approved. |
| Owner / reviewers | Product owner + Finance owner (owners); Security owner, Legal, Solution architect |
| Sources | Blueprint V1.0 §9.5, ADR-A10; Doc 04 §10; UC-274, 391–396 |
| Depends on | Phase 2.3 open decisions; Phase 2.6/2.7 |
| Required before | Any offline implementation (R8) |

## 1. Principles
Offline is a **per-command capability**, not a global switch. Each command is classified; stock and money never use last-write-wins; every offline action is durable, replayable, idempotent and reconcilable; the server remains the authority and may reject or flag replayed commands.

## 2. Command classes
| Class | Meaning |
|---|---|
| ONLINE_ONLY | Cannot run offline |
| OFFLINE_READABLE | May read cached data |
| OFFLINE_DRAFTABLE | May create drafts that have no financial/stock effect until synced and committed |
| OFFLINE_POSTABLE | May post locally with provisional effect, subject to server adjudication |

## 3. Proposed allowlist (defaults; per tenant configurable only toward stricter)
| Command | Class | Conditions / limits |
|---|---|---|
| Browse catalogue, prices, customers (cached) | OFFLINE_READABLE | Cache age shown |
| POS sale — cash / manual UPI | OFFLINE_POSTABLE | Per-device value cap per sale and per session; stock from local cache; pre-allocated invoice number block; FEFO on cached batches |
| POS sale — credit | OFFLINE_DRAFTABLE → committed only after online credit check (default) | Optionally postable up to a cached limit with per-customer offline cap (stricter policy decision) |
| Customer quick-add | OFFLINE_POSTABLE | De-duplication on sync |
| Receipts (cash) | OFFLINE_POSTABLE | Allocation done on sync |
| Goods receipt | OFFLINE_DRAFTABLE | Posted online |
| Stock counts | OFFLINE_DRAFTABLE | Variance posted online with approval |
| Returns of invoices known offline | OFFLINE_DRAFTABLE | Refund finalised online (or cash refund within cap) |
| Price override, discount above limit, invoice cancellation, stock adjustment, period actions, credit-limit change, regulated-product sale needing licence validation, payroll, journal vouchers, user/role changes | ONLINE_ONLY | Never offline |
| Gateway payments | ONLINE_ONLY | Outcome cannot be known offline |

## 4. Finality
"Final" means no longer reversible except by a compensating document. Offline sales are **provisionally final to the customer** (receipt printed) but **ledger-final only after server acceptance**. If the server rejects a replayed sale (e.g., insufficient stock, licence expired, price mismatch beyond tolerance), the outcome is a NEEDS_REVIEW item: the invoice is kept, flagged, and resolved by an authorised person (accept with adjustment, credit note, or correction) — the product never silently deletes a printed invoice. Legal finality of offline-issued invoices and numbering (gaps, series) depends on jurisdiction rules (D3101/D3102) and must be confirmed by the tax advisor before offline posting is enabled.

## 5. Time limits and sizes
Maximum offline duration per device (proposal: configurable, default hours-to-days not weeks), maximum unsynced value/count; when reached, the device blocks postable commands until synced. Cache freshness limits for prices and licence validity.

## 6. Authority and sequence
Each device has an identity, a pre-allocated number block per document series, and a monotonic local sequence; branch authority model (single device vs several devices per branch) decided here: proposal — each device owns its block; stock is reserved per device only through online allocation; otherwise sales draw on last synced balance with conflict handling in D3203.

## 7. Security
Encrypted local store, device binding, short-lived offline credentials limited to least-privilege offline roles, remote revocation on reconnect, local data expiry, tamper detection, signed updates (D3202/D3205).

## 8. Governance
Allowlist and limits are a versioned policy object, changeable only by FA with audit; per-jurisdiction overrides; the policy version is stored on every offline command.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3201-OD-01 | Value caps, duration, unsynced limits | Product + Finance |
| D3201-OD-02 | Credit sale offline: allowed or not | Finance |
| D3201-OD-03 | Legal finality and numbering of offline invoices | Tax advisor |
| D3201-OD-04 | Multi-device-per-branch authority model | Architect |
| D3201-OD-05 | Regulated-product sale offline | Compliance |

## 10. Acceptance criteria
- AC-D3201-01: Every command in the system is classified in the allowlist.
- AC-D3201-02: Tests prove ONLINE_ONLY commands cannot be executed offline.
- AC-D3201-03: Owners and legal reviewers sign finality rules.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Policy framework authored |
