# D3604 — Security Architecture & Threat Model

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for security review. A design-time threat model; not a penetration test, audit or certification. |
| Owner / reviewers | Security owner (owner); Solution architect, DevOps lead, Privacy owner |
| Sources | Doc 07, Doc 25, Doc 26; D2711; D3601; Blueprint V1.0 §6–§7, §10 |
| Depends on | D3601; module data flows |
| Required before | R0 (baseline), R3 release gate |

## 1. Security objectives
Confidentiality of tenant, customer and financial data; integrity of money and stock; availability of selling; accountability through audit; strict tenant isolation; least privilege; safe AI use.

## 2. Trust zones
| Zone | Contents | Trust |
|---|---|---|
| Z0 Internet | Browsers, mobile apps, partner systems, providers | Untrusted |
| Z1 Edge | CDN, WAF, load balancer | Semi-trusted filter |
| Z2 Application | API, workers, AI service | Trusted after authentication |
| Z3 Data | PostgreSQL, Redis, object storage | Highly trusted; reachable only from Z2 |
| Z4 Control | CI/CD, secrets/KMS, IaC state, observability | Privileged; strict access |
| Z5 Branch edge (later) | Local runtime, SQLite journal | Semi-trusted device |
| Z6 Platform support | Console, support sessions | Privileged human access |

## 3. Identity and access architecture
- Authentication: OIDC with Keycloak (ADR-A2): one realm, tenant as a claim; franchise code resolves tenant at login; MFA for privileged roles (set of roles = D2711-OD-01); partners in a separate pool (ADR-B5).
- Tokens: short-lived access tokens; rotating refresh tokens with reuse detection; session and device records revocable; lockout and rate limits on login.
- Authorisation: default-deny RBAC + scope (tenant → entity → branch) + contextual rules (amount, product class, device trust) + approval limits; implemented in a shared library and enforced in the application layer.
- Service identity: workers and AI tools run with scoped service identities; AI tools never get database credentials.
- Privileged access: break-glass accounts, just-in-time elevation, session recording where feasible; platform support access is time-boxed, reason-coded, tenant-visible.

## 4. Data protection
| Class | Examples | Controls |
|---|---|---|
| Restricted | credentials, tokens, supplier bank data, salary data, KYC numbers | Field-level encryption, strict RBAC, masking, no logging |
| Confidential | invoices, journals, customer/farmer data, prices/cost | Encryption at rest/in transit, RBAC, audit, retention |
| Internal | configuration, non-sensitive logs | Access control |
| Public | marketing, published docs | — |
Keys in managed KMS with rotation; TLS 1.2+ everywhere including internal calls where practical; backups encrypted; exports signed-URL, short-lived, audited.

## 5. Application security controls
Input validation by schema at the boundary; output encoding; parameterised queries only; allow-listed sort/filter; DTO allow-lists (no mass assignment); CSRF protection for cookie flows; strict CORS; security headers; rate limiting per tenant/user/IP; request size limits; file upload validation and malware scanning; SSRF protection on any URL fetch; dependency and container scanning in CI; secrets scanning; SAST/DAST on schedule; signed images.

## 6. Threat model (STRIDE by component)
| Component | Threat | Example | Mitigation |
|---|---|---|---|
| Browser / mobile | Spoofing | Stolen session | Short tokens, device binding, revocation, MFA |
| API boundary | Tampering | Client supplies tenant/price | Server derives tenant; recompute totals; DTO allow-lists |
| API boundary | Info disclosure | IDOR | RLS, composite FKs, 404 for foreign IDs, generated tests |
| Application | Elevation | Self-approval, role escalation | Maker-checker, permission checks per use case, role change audit |
| Application | Repudiation | Denied cancellations | Immutable audit with actor, device, correlation |
| PostgreSQL | Tampering | Edit ledger rows | Revoked UPDATE/DELETE, triggers, restricted roles, PITR |
| PostgreSQL | Info disclosure | RLS bypass via owner role | Non-owner app role, FORCE RLS, introspection test |
| Redis / queues | Tampering | Poisoned jobs | Signed/validated payloads, tenant id mandatory, DLQ review |
| Object storage | Info disclosure | Public bucket / guessed URL | Private buckets, signed URLs, tenant prefixes |
| Webhooks | Spoofing | Fake payment event | Signature, timestamp, replay protection |
| AI service | Tampering | Prompt injection through documents | Treat input as untrusted; typed tools; approvals; no direct writes |
| AI service | Info disclosure | Cross-tenant retrieval | Tenant filter on retrieval; separate indexes or enforced filters |
| CI/CD | Tampering | Malicious dependency/image | Lockfiles, scanning, signed artefacts, protected branches, least-privilege deploy roles |
| Secrets/KMS | Info disclosure | Leaked key | Vault, rotation, no secrets in code/logs, scanning |
| Branch edge | Tampering | Stolen device | Encrypted store, device binding, remote revocation, local expiry |
| Support console | Elevation | Support abuse | JIT access, visibility, audit, approval |
| Observability | Info disclosure | PII in logs/traces | Redaction, allow-listed fields, access control |
| Whole system | Denial of service | Heavy reports, floods | Replica, quotas, rate limits, autoscaling, backpressure |

## 7. Security monitoring
Centralised audit and security events; alerts for impossible travel, repeated failures, privilege changes, mass export, RLS/authz anomalies, webhook signature spikes, DLQ growth; log retention per policy; incident response process (severity, roles, evidence preservation, notification obligations determined by Legal).

## 8. Supply chain and change
Pinned dependencies; SBOM generated per build; vulnerability SLAs by severity; review of new dependencies; protected main branch and required reviews; infrastructure changes via reviewed IaC; emergency change procedure with retrospective review.

## 9. Privacy by design
Data inventory per module; purpose and consent (UC-147); minimisation; retention and anonymisation (UC-160); subject-access/export procedures; vendor list; DPIA-style review for AI features; no sensitive-attribute inference.

## 10. Security testing plan
Per release: generated IDOR/authz suite, mass-assignment and injection tests, webhook tamper tests, dependency/container/secret scans; per quarter: external vulnerability scan; before production data and at major releases: independent penetration test (D3605); annual tabletop incident exercise.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3604-OD-01 | MFA mandatory roles and methods | Security |
| D3604-OD-02 | Keycloak hosting model and HA | Architect + Security |
| D3604-OD-03 | Field-level encryption fields and key hierarchy | Security + Privacy |
| D3604-OD-04 | Log and audit retention periods | Legal + Privacy |
| D3604-OD-05 | Breach notification obligations by jurisdiction | Legal |

## 12. Acceptance criteria
- AC-D3604-01: Every threat in §6 has a mitigation mapped to a test or control owner.
- AC-D3604-02: Tenant isolation, authz and webhook suites are green in CI.
- AC-D3604-03: Independent review finds no unresolved Critical/High before production data.
- AC-D3604-04: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
