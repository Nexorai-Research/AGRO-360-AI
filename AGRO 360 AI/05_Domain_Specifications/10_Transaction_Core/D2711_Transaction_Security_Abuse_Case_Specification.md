# D2711 — Transaction Security & Abuse-Case Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for security review. Not a penetration test or certification. |
| Owner / reviewers | Security owner (owner); Solution architect, Finance owner, QA lead |
| Sources | D2701–D2710; Blueprint V1.0 §10.1; Doc 07 |
| Depends on | D2703–D2709 |
| Required before | R3 release gate |

## 1. Assets and actors
Assets: money (receipts, payments, journals), stock, customer credit, personal data, supplier bank data, audit trail, tenant isolation. Actors: cashier, manager, accountant, purchase officer, franchise admin, platform support, external partner, attacker (outsider, malicious insider, compromised device).

## 2. Trust boundaries
Browser/device → API boundary → application layer → database; worker queue; provider webhooks; object storage; AI tier; platform console. Authorisation is enforced in the application layer; UI hiding is not a control.

## 3. Abuse cases
| ID | Abuse case | Impact | Controls | Test |
|---|---|---|---|---|
| AB-01 | Read/modify another tenant's record by changing an ID (IDOR) | Data breach | RLS; composite FKs; 404 on foreign IDs | Generated cross-tenant test for every endpoint |
| AB-02 | Forge tenant id in body/header | Cross-tenant access | Tenant from token only; ignore client value | Forged-context tests |
| AB-03 | Cashier raises own discount/price | Revenue loss | Role limits; approval bound to payload; floor margin | Limit and payload-change tests |
| AB-04 | Self-approval of PO/adjustment/write-off | Fraud | Maker-checker; creator ≠ approver | Self-approval denial tests |
| AB-05 | Replay of finalise/payment command | Duplicate invoice/payment | Idempotency key + request hash; unique source constraints | Replay tests |
| AB-06 | Race to oversell last unit | Stock integrity | Atomic balance guard; lock order | Concurrency tests |
| AB-07 | Edit/delete posted journal or movement | Fraud/cover-up | Immutable rows; revoked UPDATE/DELETE; triggers | Negative DB tests |
| AB-08 | Cancel invoices after taking cash (skimming) | Cash loss | Cancel needs BM/AC/FA, reason, time limit; numbers retained; daily cancellation report; shift reconciliation | Workflow + report tests |
| AB-09 | Posting into closed period to hide items | Misreporting | Service + DB period check; reopen controlled | Period tests |
| AB-10 | Spoofed or replayed payment webhook | False "paid" | Signature + timestamp + dedupe; unknown reference quarantined | Tampered webhook tests |
| AB-11 | Mass assignment (client sets price, status, tenant) | Privilege escalation | Explicit DTO allow-lists; server computes totals | Mass-assignment tests |
| AB-12 | SQL injection / unsafe filters | Data breach | Parameterised queries; allow-listed sort/filter fields | Static + dynamic tests |
| AB-13 | Export of customers/prices by insider | Data leak | Export permission, audit, rate limit, masking | Export tests |
| AB-14 | Supplier bank detail change fraud | Payment diversion | Change approval; notification to old contact; audit | Workflow test |
| AB-15 | Stolen/lost device session | Account takeover | Short-lived tokens; device revocation; MFA for privileged | Revocation tests |
| AB-16 | Secrets or personal data in logs | Leak | Log redaction; secret scanning | Log tests |
| AB-17 | Price list tampering to create discounts | Revenue loss | Price-list publish needs permission/approval; effective-dated; audit | Tests |
| AB-18 | Credit-limit bypass via split invoices | Bad debt | Credit check on aggregate exposure | Test |
| AB-19 | Platform support abuse | Insider access | Time-boxed, reason-coded, visible, audited sessions | Session tests |
| AB-20 | Denial of service via heavy reports on primary | Outage | Replica/projections; rate limits; quotas | Load tests |

## 4. Data classification and handling
Financial (invoices, journals), personal (customers, farmers, employees), supplier bank details, credentials/tokens, audit. Encryption at rest and in transit; field-level encryption for the most sensitive fields; masking by role; retention per D3105.

## 5. Audit requirements
Record actor, tenant, device, action, target, before/after hash, outcome, correlation id for: login events, approvals, overrides, cancellations, reversals, adjustments, exports, permission changes, price-list publication, period lock/reopen, support access. Audit rows are append-only.

## 6. Security acceptance gates
- AC-D2711-01: Every abuse case has an automated test or a documented manual test with evidence.
- AC-D2711-02: Cross-tenant suite passes for all endpoints and workers.
- AC-D2711-03: Dependency, container and secret scans clean for release.
- AC-D2711-04: Independent penetration test (D3605) before production data.
- AC-D2711-05: Reviewer records decision.

## 7. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2711-OD-01 | MFA scope (which roles are mandatory) | Security |
| D2711-OD-02 | Cancellation limits and alerting thresholds | Finance |
| D2711-OD-03 | Field-level encryption list | Security + Privacy |

## 8. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
