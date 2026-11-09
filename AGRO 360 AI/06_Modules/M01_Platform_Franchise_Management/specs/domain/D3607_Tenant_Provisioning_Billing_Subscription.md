# D3607 — Tenant Provisioning, Billing & Subscription

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored design. Plans, prices and legal terms are commercial decisions (D3802). Tax treatment of subscription invoices needs a tax advisor. Not approved. |
| Owner / reviewers | Platform product owner (owner); Commercial owner, Finance owner, Security owner |
| Sources | Doc 21, Doc 25; D3802; UC-001–020, 421–424; Blueprint V1.0 |
| Depends on | Tenant platform; commercial model |
| Required before | SaaS commercial release (R5; basic provisioning R0) |

## 1. Scope
Tenant (franchise) provisioning, plan and entitlement model, usage metering and limits, subscription lifecycle, billing and invoicing to the tenant, payment collection, suspension/reactivation/termination, white-label settings, platform console workflows.

## 2. Provisioning (R0)
Create franchise → unique id/code → default configuration (roles, tax placeholders, chart of accounts template, document series, templates, payment modes) → initial admin invite → welcome checklist. Atomic and idempotent; provisioning events audited; failures leave a resumable state, never a half-created tenant exposed to users. Silo option provisions dedicated database from IaC (D3601).

## 3. Plans and entitlements
Plan versions (immutable once sold) define: modules enabled, limits (branches, users, devices, SKUs, documents/month, storage, AI quota, messaging quota), features flags, support tier, price components. Entitlement = plan + add-ons + overrides with effective dates. Enforcement points: API gateway checks, module feature flags, usage counters. Changing a plan mid-period applies proration rules per commercial policy.

## 4. Metering
Usage events (invoices created, active users, SKUs, storage, messages, AI tokens, API calls) recorded idempotently into counters; period aggregation; transparent usage view for tenant admins; soft limit warnings, hard limits with grace; overage rules per plan.

## 5. Subscription lifecycle
TRIAL → ACTIVE → PAST_DUE (grace) → SUSPENDED → CANCELLED/TERMINATED; plus UPGRADE/DOWNGRADE/RENEW/PAUSE as transitions. Rules: trial limits; dunning schedule with reminders; suspension makes the tenant read-only (never deletes data), retains ability to export; reactivation restores service; termination triggers export window then retention/deletion per D3803/D3105. All transitions audited; actions by platform finance/admin roles with maker-checker for credits and waivers.

## 6. Billing
Invoice generation per cycle (monthly/annual) with plan fees, add-ons, usage, taxes (jurisdiction rules via D3102 engine for platform entity), credits/adjustments, numbering series for platform invoices; payment methods and collection via provider (D3402) or manual; receipts; refunds with approval; revenue and receivable tracking in the platform's own books (separate from tenant ledgers); statements and tax documents.

## 7. Platform console (SA/PF roles)
Franchise list/health, create/edit/suspend/terminate, plan assignment, entitlement overrides, usage dashboards, billing records, support sessions (time-boxed, reason, tenant-visible), announcements, audit viewer. Strict separation: platform staff cannot see tenant business data without an audited support session.

## 8. Tenant self-service
Admin portal: plan details, usage, invoices, payment method, add-ons, users/devices count, data export request, cancellation request; clear messaging of limits and consequences.

## 9. Security and compliance
Role-based platform access with MFA; audit of all console actions; tenant isolation of billing data; PCI scope minimised via provider; data export/deletion respects D3105; contractual terms versioned and acceptance recorded.

## 10. API and events
POST /platform/franchises, :suspend|reactivate|terminate; POST /platform/subscriptions, :change-plan|cancel; GET /platform/usage; events FranchiseCreated, EntitlementChanged, UsageLimitReached, SubscriptionStateChanged, InvoiceIssued.

## 11. Tests
Provisioning idempotency and rollback; entitlement enforcement at API and UI; metering accuracy under retries; proration cases; dunning and suspension flows; reactivation; termination export; billing totals and tax lines; maker-checker on credits; tenant isolation; console permission matrix.

## 12. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3607-OD-01 | Plans, limits and pricing | Commercial |
| D3607-OD-02 | Grace and dunning periods | Commercial + Finance |
| D3607-OD-03 | Billing entity, tax and invoice format | Tax advisor + Finance |
| D3607-OD-04 | Payment collection provider | Finance + Legal |
| D3607-OD-05 | Overage policy | Commercial |

## 13. Acceptance criteria
- AC-D3607-01: A tenant can be created, billed, suspended, reactivated and terminated end to end with audit and no data loss.
- AC-D3607-02: Entitlements are enforced server-side.
- AC-D3607-03: Reviewer records decision.

## 14. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
