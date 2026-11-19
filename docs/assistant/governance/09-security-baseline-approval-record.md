# 09 Security Baseline Approval Record

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

Frozen from `security/` (not regenerated). Approval: **explicit owner approval on 2026-11-18** (`decisions/README.md`), reconfirmed by Prompt 07 section 1.

## 1. Baseline content

| Area                        | Frozen content                                                                                          | Document                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------- |
| Authentication boundaries   | existing token verification only; no assistant login; identity never from conversation                  | `security/02`             |
| Authorization               | 8 levels, capability matrix of 20, `ai.assistant.use` with default grants                               | `security/03`             |
| Tenant isolation            | boundaries and 7 mandatory scenarios; isolation test for every new store                                | `security/04`             |
| Business action permissions | Classes A to D; Class D never executed                                                                  | `security/06`             |
| Approval governance         | bound, single-use, expiring approvals; 10 states; second approver rules                                 | `security/07`             |
| Data protection             | 4 classes, external processing boundaries                                                               | `security/08`             |
| Memory and knowledge        | per-store rules                                                                                         | `security/09`             |
| Audit                       | capture list and integrity approach                                                                     | `security/11`             |
| Threat model                | 38 threats (inherent: 7 Critical, 20 High, 11 Medium; residual after mitigation assumes implementation) | `security/12`, `13`       |
| Requirements and tests      | 82 SEC requirements, 30 security tests, 11 unresolved security issues                                   | `security/01`, `14`, `16` |

## 2. Preservation check

The validation phase found no contract contradicting a security requirement except two items: the control level of `add_customer` (VF-04) and the undefined enforcement point for chat-write approval (VF-01). Neither changes a security requirement; both need decisions. Security requirements are preserved unchanged in this freeze.

## 3. Conditions on the security approval

| Condition                                                                                                               | Item                         |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Enforcement point and approval record for chat writes                                                                   | VF-01, VF-02                 |
| Processor approver and terms                                                                                            | VF-03, SI-01, SI-02          |
| add_customer control level                                                                                              | VF-04                        |
| Encryption at rest, audit chain, shared limits, scope enforcement, read reach, argument provenance, stale authorization | SI-03 to SI-07, SI-09, SI-11 |

Security-critical changes follow `10` category SECURITY-CRITICAL CHANGE and need owner approval and Security Lead review. No security implementation exists or was changed.
