# D3802 — Commercial Packaging, Pricing & Support Model

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored **structure and options**. It contains **no prices, discounts or commitments** — those are commercial decisions requiring market validation. Not approved. |
| Owner / reviewers | Commercial owner / Founder (owner); Product owner, Finance owner, Legal, Support lead |
| Sources | D3607, Doc 21; Matrix release scope (R0–R8); D3705 |
| Depends on | D3607; market validation |
| Required before | Commercial launch |

## 1. Purpose
Provide the framework that turns product capability into sellable packages, a billing model and a service commitment, consistent with what the platform can technically enforce (entitlements, metering) and operationally deliver (support, onboarding).

## 2. Segmentation hypotheses (to validate)
| Segment | Description | Needs |
|---|---|---|
| Single-shop retailer | 1 branch, 1–3 counters, owner-operated | Fast POS, stock/expiry, credit, GST data, simple reports, low price, local language support |
| Multi-branch retailer / small chain | 2–10 branches | Transfers, central purchasing, branch reports, approvals |
| Distributor / wholesaler | B2B ordering, credit-heavy | Price tiers, portals, receivables, logistics |
| Enterprise / franchisor | Many franchises, white-label | Multi-entity, SSO, governance, silo options |
Interviews and pilots decide actual segments and willingness to pay.

## 3. Package structure (illustrative, not decided)
| Package | Intended contents (mapped to releases) |
|---|---|
| Core | R0–R4 capabilities: POS, inventory with batch/expiry, procurement, credit, accounting, compliance basics, reports |
| Growth | + quotations/orders, transfers/counts, bank reconciliation, GST data preparation, returns variants (R5), messaging |
| Advanced | + agriculture CRM, HR/payroll, logistics (R6), AI features (R7) |
| Connected | + offline POS, payment gateway, portals, devices, API/webhooks (R8) |
| Enterprise | + SSO, silo database, white-label, dedicated support, custom SLAs |
Add-ons: extra branches/users/devices, messaging bundles, AI quota, storage, premium support, onboarding/migration services, hardware bundles (resale or partner).

## 4. Pricing model options
Per-branch subscription; per-user; tiered by usage (invoices/month); base + add-ons; annual discount; one-time onboarding fees; messaging at cost-plus; hardware pass-through. Selection criteria: simplicity for small shops, alignment with cost drivers (support, messaging, AI usage), predictability, margin by segment, ease of metering (D3607). Free trial/pilot terms and conversion rules.

## 5. Cost model (inputs for pricing)
Cloud infrastructure per tenant profile (D3601/D3602), messaging/AI/third-party fees, support cost per ticket and per tenant, onboarding effort (D3704), payment fees, sales/partner commission, compliance and audit costs. Unit economics per segment tracked monthly.

## 6. Support tiers (framework)
| Tier | Channels | Hours | Response targets | Extras |
|---|---|---|---|---|
| Standard | In-app, email | Business hours | Per severity table | Knowledge base |
| Plus | + phone/WhatsApp | Extended | Faster | Onboarding assistance |
| Premium / Enterprise | + named contact | Extended/24×7 for S1 | Fastest | Reviews, custom SLA |
Targets are set after capacity planning; SLA credits/penalties (if any) are legal decisions and must be backed by measured SLOs (D3602).

## 7. Onboarding and services
Packages: self-serve (templates + videos), assisted (guided setup + data import), full-service (migration, training, hypercare). Fees and what is included are explicit; custom development excluded or separately scoped; hardware advice and installation via partners.

## 8. Contract and policy elements (for Legal)
Terms of service, data processing terms, acceptable use, SLA, support policy, fair-use limits, price-change and renewal rules, termination and data return (D3803), liability limits, subprocessor list, regional/tax clauses. Platform invoices comply with local tax rules (D3607).

## 9. Channels and partners
Direct sales, reseller/implementation partners, manufacturer or distributor programmes; partner margin and certification requirements; white-label rules.

## 10. Metrics
Trial-to-paid conversion, ARPA, churn, expansion, CAC/payback, support cost ratio, onboarding duration, NPS/CSAT, usage vs plan limits.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3802-OD-01 | Target segments and launch order | Founder + Product |
| D3802-OD-02 | Package boundaries and add-ons | Commercial + Product |
| D3802-OD-03 | Price points and pricing metric | Commercial + Finance |
| D3802-OD-04 | Support tiers and SLA commitments | Commercial + Support |
| D3802-OD-05 | Partner/reseller model | Commercial |

## 12. Acceptance criteria
- AC-D3802-01: Packages map to enforceable entitlements (D3607) and deliverable support capacity.
- AC-D3802-02: Pricing validated with pilot customers; contracts reviewed by Legal.
- AC-D3802-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Options and structure authored (no prices) |
