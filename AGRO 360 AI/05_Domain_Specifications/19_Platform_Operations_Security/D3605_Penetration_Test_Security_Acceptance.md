# D3605 — Penetration Test & Security Acceptance

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored plan and acceptance criteria. No test has been performed. Not approved. |
| Owner / reviewers | Security owner (owner); Engineering lead, Product owner, QA lead |
| Sources | D3604, D2711, D3702; Doc 07 |
| Depends on | D3604; deployed test environment |
| Required before | Release gate (before production data) |

## 1. Objectives
Independently validate that the security controls in D3604/D2711 work against realistic attacks, and set clear release thresholds and remediation timelines.

## 2. Scope
In scope: web app, public/partner/mobile APIs, authentication and session management, authorisation (incl. tenant isolation, IDOR, privilege escalation), business-logic abuse (D2711 cases), file upload/OCR pipelines, webhooks, admin/platform console, AI/agent tools (prompt injection, tool abuse, cross-tenant retrieval), edge client and sync API, infrastructure configuration review (cloud, containers, secrets, network), CI/CD supply chain review. Out of scope unless agreed: social engineering, physical attacks, denial-of-service at scale on production, third-party provider systems.

## 3. Test types and cadence
| Type | When | By |
|---|---|---|
| Automated SAST/SCA/secret/container scans | Every commit | Pipeline |
| DAST on staging | Nightly/weekly | Security |
| Internal authorisation/IDOR suite | Every commit/nightly | QA |
| **Independent penetration test** | Before first production data; then annually and after major architecture change | External qualified firm |
| Architecture/threat-model review | Per major release | Security + Architect |
| Red-team exercise (AI/agents) | Before AI release | Security + AI lead |
| Retest of fixes | After remediation | Same tester |

## 4. Rules of engagement
Written authorisation; named testers; dedicated test environment with production-like configuration and synthetic data; time window; contact and stop procedures; no data exfiltration of real personal data; findings handled confidentially; credentials for multiple roles and two tenants provided to test isolation; scope list and test plan agreed in advance.

## 5. Test plan highlights
Tenant isolation: access across tenants via every object type and path (API, files, exports, jobs, events, AI); auth: token handling, MFA, lockout, session fixation/refresh reuse; authz: horizontal/vertical escalation, mass assignment, approval bypass, maker-checker bypass; business logic: price/discount tampering, replay, race conditions on stock/payments, cancellation abuse, period-lock bypass; input handling: injection, deserialisation, SSRF, XXE, path traversal, file upload; webhooks: spoofing/replay; secrets exposure; cloud misconfiguration; edge device theft scenarios; AI: indirect prompt injection, tool escalation, data leakage.

## 6. Severity and remediation SLAs (proposal)
| Severity | Definition | Fix SLA | Release rule |
|---|---|---|---|
| Critical | Tenant breach, auth bypass, financial manipulation, RCE | 48 h or immediate mitigation | Blocks release |
| High | Significant data exposure or privilege escalation | 7 days | Blocks release unless owner accepts documented risk |
| Medium | Limited impact or hard to exploit | 30 days | Does not block; tracked |
| Low / Info | Hardening | 90 days / backlog | Tracked |
Retest required for Critical/High; risk acceptances signed by the security owner and product owner with expiry (D3804).

## 7. Reporting and evidence
Executive summary, methodology, findings with reproduction steps, impact, CVSS-style rating, recommended fixes, retest results; evidence archive (tool outputs, screenshots) stored securely; tracking in the defect register; summary for customers on request (without exploit detail).

## 8. Security acceptance gate (release)
All must hold: no open Critical/High; independent test completed within the last 12 months and after the last major change; automated suites green (tenant, authz, idempotency); dependency/container scans without unresolved Critical/High; secrets scan clean; incident response and backup/restore drills done; logging/alerting verified; D2711 abuse cases evidenced; privacy checklist (D3105) complete; signed by security owner.

## 9. Programme extras
Vulnerability disclosure policy and contact; bug-bounty consideration after maturity; patch management SLAs; periodic access reviews; security training for developers; tabletop exercises.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3605-OD-01 | Selection and budget for external testers | Product + Security |
| D3605-OD-02 | Remediation SLAs and risk-acceptance authority | Security + Product |
| D3605-OD-03 | Customer-facing security summary policy | Commercial + Security |

## 11. Acceptance criteria
- AC-D3605-01: Independent test completed with all Critical/High fixed and retested.
- AC-D3605-02: Gate checklist in §8 signed.
- AC-D3605-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
