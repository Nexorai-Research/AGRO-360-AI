# D3402 — Payments, Banking & Settlement

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored integration design. Provider not selected; legal/security review required before onboarding. Not approved. |
| Owner / reviewers | Finance owner (owner); Security owner, Legal, Integration lead |
| Sources | D2707, D3401, S03, D3604; UC-171, 187, 271, 358–359 |
| Depends on | D2707; D3401; legal/security |
| Required before | Payment integration (R8) |

## 1. Scope
Onboarding of payment providers and banks, tokenisation and data scope, intent/capture/refund flows (per D2707), webhooks, settlement and fee handling, bank statement ingestion, reconciliation, disputes/chargebacks, tenant-level configuration.

## 2. Provider onboarding checklist
Commercial and legal terms; supported methods (UPI, cards, wallets, net banking); sandbox availability; API/webhook documentation; settlement cycle and fee structure; refund and chargeback rules; data protection and card-data scope (provider-hosted fields or redirects so the platform never touches card data); security assessment; uptime history; support channels; regional/regulatory fit; exit plan. Output: provider dossier and adapter implementation plan.

## 3. Account model
Tenants connect their **own merchant accounts** (platform does not hold funds) unless a separate payment-facilitator model is chosen later (legal/regulatory decision outside this document). Credentials stored by reference; per-tenant webhook secrets; environment separation.

## 4. Flows
- Collect: createIntent → customer pays (QR/link/device) → webhook/status → CAPTURED → invoice finalise (D2706/D2707). Static UPI QR with manual confirmation remains an option without gateway.
- Refund: from return/credit note with approval; provider refund call; status tracking.
- Payout/settlement: provider settlement files or API → settlement lines per payment, fees, taxes on fees, net amount, payout date and bank reference.
- Disputes: provider notification → case record → evidence upload → outcome → ledger entries (D2708).

## 5. Reconciliation
Daily: match CAPTURED payments to provider settlement lines by provider reference and amount; match settlement payouts to bank statement credits (S03); categories MATCHED, MISSING_IN_PROVIDER, MISSING_IN_SYSTEM, AMOUNT_MISMATCH, FEE_DIFFERENCE, TIMING; exception queue with owner; fee and chargeback journals via approved posting rules; reconciliation report per tenant and provider.

## 6. Security and compliance posture
No card data stored or logged; provider tokens only; TLS; signature verification; IP allow-list where offered; least-privilege API keys; rotation; audit of configuration and refunds; fraud controls (velocity limits, amount thresholds). Compliance obligations (card-industry standards, central-bank rules, KYC of merchants) are determined with Legal; the product does not claim compliance by itself.

## 7. Failure handling
Timeouts → UNKNOWN; webhook loss → status polling; duplicate webhooks → dedupe; provider outage → fallback to manual tenders with warning; partial settlements; reversed payouts handled as adjustments.

## 8. Operations
Dashboards: success rate by method, UNKNOWN count/age, settlement delay, refund backlog, reconciliation exceptions; alerts; runbook EX-07/EX-12 (D2713); provider status monitoring.

## 9. Tests
Sandbox contract tests; fake provider failure modes; webhook tamper/replay; settlement file parsing with edge cases; reconciliation categories; refund limits; tenant isolation of credentials; idempotent reprocessing.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3402-OD-01 | Provider(s) and methods at launch | Finance + Product |
| D3402-OD-02 | Merchant-of-record model | Legal + Finance |
| D3402-OD-03 | Fee accounting and tax treatment | Finance + Tax advisor |
| D3402-OD-04 | Dispute handling ownership | Finance + Support |

## 11. Acceptance criteria
- AC-D3402-01: Reference adapter passes certification in sandbox with all failure scenarios.
- AC-D3402-02: Reconciliation exceptions are detected and resolvable in test.
- AC-D3402-03: Legal/security reviewers record decision before production credentials are used.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
