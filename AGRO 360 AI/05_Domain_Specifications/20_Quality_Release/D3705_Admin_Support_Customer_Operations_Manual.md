# D3705 — Admin, Support & Customer Operations Manual

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored operating model. SLAs and staffing are commercial/ops decisions. Not approved. |
| Owner / reviewers | Support/operations lead (owner); Product owner, Security owner, Commercial owner |
| Sources | Doc 20, Doc 27; D3606–D3608, D3803; UC-013–014, 018 |
| Depends on | D3606–D3608 |
| Required before | Operations handoff (R4 pilot) |

## 1. Service model
Tiers: L1 (first response, how-to, account issues), L2 (product specialists, data/config problems, reconciliation help), L3 (engineering). Channels: in-app help and ticket form, email, phone/WhatsApp (as plan allows), status page. Hours and languages per support tier (D3802). Service catalogue lists what is included (how-to, configuration, incident response, data export) and excluded (custom development, accounting/tax advice, hardware repair).

## 2. Ticket lifecycle
NEW → TRIAGED (category, severity, tenant, product area) → IN_PROGRESS → WAITING_CUSTOMER → RESOLVED → CLOSED (customer confirmation or auto-close). Severity: S1 cannot sell/data integrity/security, S2 major function degraded, S3 minor/how-to, S4 request. Targets (response/update/resolution) configurable per plan (UC-G? SLA engine per Doc 20); pause rules; escalation paths; duplicate/related-ticket linking; root-cause tagging for product feedback.

## 3. Support tooling and safe access
Ticketing system integrated with tenant id and diagnostics; knowledge base; **support access sessions** (UC-014): customer-visible, time-boxed, reason-coded, read-only by default, elevated only with customer consent, fully audited; no standing access to tenant data; no production database access for support; use admin tools that call audited APIs (reconciliation views, DLQ viewer, rebuild requests via engineering).

## 4. Common procedures (L1/L2)
| Request | Procedure |
|---|---|
| User cannot log in | Verify identity; check lockout/MFA/device; reset via approved flow |
| Role/permission change | Tenant admin performs; support guides; never share credentials |
| Wrong stock/price/invoice | Explain correction flows (adjustment, reversal, credit note); no direct edits |
| Period locked / closing issue | Walk through checklist (S03); reopen only by tenant AC/FA with reason |
| Printer/scanner issue | Hardware guide (D3404), supported list, remote diagnostics |
| Slow performance | Collect correlation ids; check status; escalate L3 with traces |
| Sync/offline issue | Check device status; conflict inbox guidance; escalate (D3203) |
| Message not delivered | Check consent, template, provider status |
| Data export / deletion request | Verify authority; route to D3803/D3105 procedure |
| Billing question | Billing team (D3607) |

## 5. Tenant administration tasks (for tenant admins)
Create/disable users and devices, assign roles and approval limits, configure branches/warehouses/series/tax/templates, manage integrations, review audit log, run reports, request exports, manage subscription; checklists for month-end and year-end.

## 6. Customer communication
Templates for incident notices, maintenance, release notes, onboarding, renewal, deprecations; language per customer; approval rules for S1 communications; proactive health outreach based on usage signals (consent-respecting).

## 7. Escalation and incidents
Support can declare an incident (D3606); L3 on-call engagement rules; customer-facing updates cadence; post-incident follow-up with affected tenants.

## 8. Quality and metrics
First response time, time to resolution, backlog age, reopen rate, CSAT, top issue categories, knowledge base deflection, escalation rate, defects found via support; monthly review feeding product backlog.

## 9. Staffing and training
Role descriptions, onboarding curriculum (product, domain basics, tools, security/privacy), shadowing, quality reviews, language coverage; privacy training for access to customer data.

## 10. Security and privacy rules for support
Least privilege; no personal data in tickets unless needed; redaction guidance; screenshots handled securely; retention of ticket data; separation between support and engineering production access; background checks per policy.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3705-OD-01 | Support hours, channels, languages per plan | Commercial + Support |
| D3705-OD-02 | SLA targets | Commercial + Product |
| D3705-OD-03 | Ticketing/KB tooling | Support + Engineering |
| D3705-OD-04 | Out-of-hours coverage for S1 | Operations |

## 12. Acceptance criteria
- AC-D3705-01: All procedures in §4 tested on a staging tenant by support staff.
- AC-D3705-02: Support access sessions are audited and customer-visible.
- AC-D3705-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
