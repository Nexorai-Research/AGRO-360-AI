# D3403 — WhatsApp, SMS, Email & Notifications

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored design. Provider terms, template approval processes and consent rules must be verified. Not approved. |
| Owner / reviewers | Communications product owner (owner); Privacy owner, Legal, Integration lead |
| Sources | Doc 09; D3105, D3401, D2904; UC-241–248, 267–268; features SRC-161–170 |
| Depends on | CRM; D3105; D3401 |
| Required before | R4 (in-app, email, templates), R8 (WhatsApp/SMS providers) |

## 1. Scope
Notification centre (in-app), email, SMS, WhatsApp Business; templates; event-driven alerts; scheduled reports; reminders; campaigns; consent and opt-out; delivery tracking; provider abstraction.

## 2. Architecture
Domain events → notification rules → message composer (template + data) → consent and policy check → channel selection → provider adapter (queue, rate limit) → delivery status callbacks → delivery log. Business modules never call providers; they publish events or call the Communications port.

## 3. Message types
| Type | Examples | Consent basis (to be set by Legal) | Approval |
|---|---|---|---|
| Transactional | Invoice share, payment receipt, delivery update | Service relationship | Template approved once |
| Reminder | Payment due, licence/expiry, appointment | Service relationship / consent | Template approved once |
| Operational (internal) | Low-stock, daily summary to owner | Internal users | Owner configures |
| Marketing / campaign | Offers, greetings, new season | Explicit consent per channel | Template + campaign approval |
| Security | OTP, login alerts | Security necessity | System templates |

## 4. Templates
Versioned, multi-language, with variables and sample data; channel-specific constraints (WhatsApp pre-approved templates, SMS sender id and registered templates, email HTML/plain); approval workflow (draft → review → approved → provider-approved); quiet hours; character limits; preview and test send; tenant branding within limits.

## 5. Consent and preferences
Consent registry (D2904): purpose × channel × customer, source, time, wording version; preference centre; opt-out keywords honoured immediately across channels; suppression list; per-message check at send time (not only at campaign build); evidence retained; children/vulnerable data excluded by policy; frequency caps per customer.

## 6. Delivery state
QUEUED → SENT → DELIVERED → READ (where available) | FAILED(reason) | BLOCKED(consent/quiet hours/cap); provider callbacks update status idempotently; retries only for transient failures; fallback channel rules (e.g., WhatsApp fail → SMS) only for message types that allow it; cost tracking per message and tenant.

## 7. Provider abstraction
`MessagingProvider` interface: send(template, recipient, variables, idempotencyKey), parseWebhook, getStatus, quota. Multiple providers per channel with failover; credentials per tenant or shared per plan (decision); sender identities and registrations managed in the tenant settings.

## 8. In-app notification centre
Per-user inbox, unread counts, categories, deep links, mute rules, retention; real-time delivery via server-sent events/websocket with fallback polling.

## 9. Scheduled reports and alerts
Schedules (daily/weekly/monthly) executed under the owner's permissions; alert rules configurable (UC-246) with thresholds, recipients, channels; digest options to prevent flooding.

## 10. Security and privacy
No sensitive data in message bodies beyond what the template needs; links short-lived and signed; PII minimised in logs; rate limits per tenant; abuse detection (spam patterns); provider data-processing terms (D3105).

## 11. Tests
Consent enforcement for every send path; opt-out propagation; quiet hours; template variable validation; idempotent send; callback ordering; failover; frequency caps; tenant isolation; bulk campaign throttling; multilingual rendering.

## 12. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3403-OD-01 | Providers per channel; shared vs tenant credentials | Product + Legal |
| D3403-OD-02 | Marketing consent standard and wording | Legal + Privacy |
| D3403-OD-03 | Quiet hours and frequency caps | Product |
| D3403-OD-04 | Cost model (who pays message fees) | Commercial |

## 13. Acceptance criteria
- AC-D3403-01: No outbound message can bypass the consent/policy check.
- AC-D3403-02: Delivery states and failures are visible and auditable.
- AC-D3403-03: Reviewer records decision.

## 14. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
