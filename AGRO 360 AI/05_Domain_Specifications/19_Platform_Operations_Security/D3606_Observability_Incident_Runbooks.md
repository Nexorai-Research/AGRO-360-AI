# D3606 — Observability & Incident Runbooks

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored operating model. Tooling not selected; procedures untested. Not approved. |
| Owner / reviewers | SRE/DevOps lead (owner); Engineering lead, Support lead, Security owner |
| Sources | Doc 16; D3601, D3602, D2713, D3307; Technology Specification V2 (OpenTelemetry, Prometheus, Grafana, Pino) |
| Depends on | D3601–D3602; module telemetry |
| Required before | Operations (R0 baseline, production readiness) |

## 1. Telemetry standards
- **Logs:** structured JSON; fields: timestamp, level, service, version, tenant-safe id (hashed/internal), request/correlation id, user id (internal), action, outcome, duration; redaction of secrets/personal data; sampling rules; retention per class.
- **Metrics:** RED (rate, errors, duration) per endpoint; USE per resource; business SLIs (invoice commit success, outbox lag, reconciliation drift, sync lag, UNKNOWN payments, DLQ size); cardinality rules (no raw tenant ids in metric labels).
- **Traces:** OpenTelemetry end to end (client → API → DB → queue → worker → provider); propagate correlation id; sample errors and slow requests at higher rates.
- **Events/audit:** security and business audit stream separate from debug logs.

## 2. Dashboards
Service health (golden signals), POS journey, database (connections, locks, replication lag, slow queries, vacuum), queues/workers/DLQ, integrations (per connector), tenant tier usage, security (auth failures, authz denials, webhook failures), AI (D3307), cost. Each dashboard has an owner and links to runbooks.

## 3. Alerting
Alert on SLO burn and user-visible symptoms; each alert: name, condition, severity, owner team, runbook link, escalation, auto-resolve condition. Severity: S1 (page now: cannot sell, data integrity/security), S2 (page in hours: partial degradation), S3 (ticket). Alert hygiene: weekly review, silence rules with expiry, no alert without runbook. Maintenance windows suppress known noise.

## 4. On-call and escalation
Primary and secondary on-call rota; follow-the-business-hours coverage plan (shops open early/late); escalation chain: on-call engineer → engineering lead → product owner/owner; vendor contacts list; handover notes; fatigue limits. Customer support and engineering use a shared incident channel and tracker.

## 5. Incident process
1. Detect & declare (anyone can declare); assign incident commander (IC), communications lead, operations lead.
2. Triage severity; start timeline log; establish status updates cadence (S1: every 30 min).
3. Mitigate first (rollback, feature flag off, failover, scale, block bad tenant/traffic); preserve evidence.
4. Communicate: internal channel; customer status page/message with approved templates; no speculation.
5. Resolve & verify with SLIs; close.
6. **Postmortem** (blameless) within 5 working days for S1/S2: timeline, impact, root cause(s), what went well/poorly, action items with owners/dates, detection and prevention improvements; shared with stakeholders; actions tracked to completion.

## 6. Runbook index (each with prerequisites, steps, verification, rollback)
RB-01 API error spike; RB-02 high latency/DB saturation; RB-03 DB failover/restore (D3603); RB-04 outbox/DLQ backlog (D2713 EX-06); RB-05 stock/ledger reconciliation drift (EX-01/02/03); RB-06 payment provider outage/UNKNOWN payments (EX-07); RB-07 webhook failures; RB-08 identity provider outage; RB-09 tenant isolation alert (security S1); RB-10 failed migration/deploy rollback; RB-11 certificate/secret expiry; RB-12 messaging provider outage; RB-13 sync backlog/conflict surge (D3203); RB-14 AI incidents (D3307); RB-15 runaway job/cost; RB-16 noisy tenant mitigation.

## 7. Release health
Post-deploy automatic checks and canary comparison; error budget gate; automatic rollback triggers (health checks fail, SLO burn); deploy markers on dashboards.

## 8. Customer-facing status
Status page with components (Core, Reports, Messaging, Payments, AI), maintenance announcements, incident updates; tenant-targeted notices for tenant-specific issues.

## 9. Governance
Quarterly operational review (incidents, SLOs, alert quality, toil), game days for top runbooks, runbook testing before launch, ownership matrix, tooling cost review.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3606-OD-01 | Observability stack (self-hosted vs managed) | DevOps + Finance |
| D3606-OD-02 | On-call coverage hours and staffing | Engineering lead |
| D3606-OD-03 | Log/trace retention | Privacy + Ops |
| D3606-OD-04 | Status page provider | Product |

## 11. Acceptance criteria
- AC-D3606-01: Dashboards and alerts exist for every SLI in D3602 before the first production tenant.
- AC-D3606-02: Each runbook in §6 rehearsed in a game day with recorded findings.
- AC-D3606-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
