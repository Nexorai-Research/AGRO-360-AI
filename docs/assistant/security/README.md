# Intelligent Assistant - Security Architecture and Governance (Prompt 04)

Status: **APPROVED security architecture (owner, 2026-11-18), Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

Central security documentation index. Extends `docs/assistant/arch/08` (trust boundaries) and `docs/assistant/modules/10`; does not regenerate earlier phases.

| #   | Document                                  | File                                                                                               |
| --- | ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 01  | Security Architecture Specification       | [01-security-architecture-specification.md](01-security-architecture-specification.md)             |
| 02  | Authentication and Identity Security      | [02-authentication-and-identity-security.md](02-authentication-and-identity-security.md)           |
| 03  | Authorization and RBAC Specification      | [03-authorization-and-rbac-specification.md](03-authorization-and-rbac-specification.md)           |
| 04  | Tenant Isolation Security Specification   | [04-tenant-isolation-security-specification.md](04-tenant-isolation-security-specification.md)     |
| 05  | AI Security and Prompt Injection Defense  | [05-ai-security-and-prompt-injection-defense.md](05-ai-security-and-prompt-injection-defense.md)   |
| 06  | Business Action Security Specification    | [06-business-action-security-specification.md](06-business-action-security-specification.md)       |
| 07  | Human Approval Governance                 | [07-human-approval-governance.md](07-human-approval-governance.md)                                 |
| 08  | Data Protection and Privacy Specification | [08-data-protection-and-privacy-specification.md](08-data-protection-and-privacy-specification.md) |
| 09  | Memory and Knowledge Security             | [09-memory-and-knowledge-security.md](09-memory-and-knowledge-security.md)                         |
| 10  | API and Tool Security Specification       | [10-api-and-tool-security-specification.md](10-api-and-tool-security-specification.md)             |
| 11  | Audit and Accountability Specification    | [11-audit-and-accountability-specification.md](11-audit-and-accountability-specification.md)       |
| 12  | Threat Model and Attack Surface Analysis  | [12-threat-model-and-attack-surface-analysis.md](12-threat-model-and-attack-surface-analysis.md)   |
| 13  | Security Risk Register                    | [13-security-risk-register.md](13-security-risk-register.md)                                       |
| 14  | Security Testing Strategy                 | [14-security-testing-strategy.md](14-security-testing-strategy.md)                                 |
| 15  | Incident Response and Recovery Plan       | [15-incident-response-and-recovery-plan.md](15-incident-response-and-recovery-plan.md)             |
| 16  | Security Requirements Traceability Matrix | [16-security-requirements-traceability-matrix.md](16-security-requirements-traceability-matrix.md) |
| 17  | Security Acceptance Criteria              | [17-security-acceptance-criteria.md](17-security-acceptance-criteria.md)                           |

## At a glance

38 threats (inherent: 7 Critical, 20 High, 11 Medium, 0 Low; residual: 0 Critical, 0 High, 27 Medium, 11 Low), 82 security requirements, 30 security tests, 12 AI defensive controls, 8 incident scenarios, 11 unresolved security issues.

## Status

Approved by the owner on 2026-11-18 (see `../decisions/README.md`); unresolved issues SI-01 to SI-11 stay open. Next phase (PROMPT 05) starts only on explicit approval.
