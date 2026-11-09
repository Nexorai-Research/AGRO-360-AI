# D3603 — Backup, Restore, DR & Continuity Plan

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored plan with candidate schedules. RPO/RTO and retention periods are owner/legal decisions; no restore has been tested. Not approved. |
| Owner / reviewers | SRE/DevOps lead (owner); Security owner, Product owner, Legal, Finance |
| Sources | Doc 17; D3601, D3602, D3105, D3205; Blueprint V1.0 §13 |
| Depends on | D3601–D3602; data classification |
| Required before | Production readiness |

## 1. Scope and classes
| Data | Examples | Criticality |
|---|---|---|
| Transactional database | ledgers, documents, master data | Critical |
| Object storage | documents, exports, images | High |
| Configuration & secrets | IaC state, vault metadata | Critical (protected) |
| Search/queue/cache | Redis, indexes | Rebuildable (not backed up as source of truth) |
| AI artefacts | models, indexes, snapshots | Medium |
| Observability data | logs/metrics | Medium (retention policy) |
| Edge devices | local journal | Per D3205 |

## 2. Backup design
- PostgreSQL: continuous WAL archiving for point-in-time recovery + daily full/snapshot; encrypted; stored in a separate account/region; immutable/versioned storage with retention lock; integrity verification jobs.
- Object storage: versioning, cross-region replication, soft-delete retention.
- Infrastructure as code and configuration in version control; secrets recoverable through vault backup procedures; documented key recovery (KMS key policies, break-glass).
- Candidate retention: PITR window 7–35 days, daily 35 days, monthly 12 months, yearly per statutory needs (D3101/D3105); deletion requests and backups handled per D3105 note.

## 3. Restore testing
Monthly automated restore to an isolated environment with verification queries (row counts, ledger balance checks, reconciliation jobs); quarterly full-system restore drill with timing; test restoring a single tenant's data (logical export/import) for support cases; record results and fix gaps.

## 4. Recovery objectives (candidates for decision)
Targets differ by scenario: (a) human error / bad migration — PITR to a recent point, RTO hours; (b) zone failure — automatic failover, RTO minutes; (c) regional disaster — restore in DR region, RPO minutes–hour, RTO hours; (d) ransomware/compromise — restore from immutable backups, RTO hours–day. Owners choose targets balancing cost; engineering reports achievable values from drills.

## 5. DR strategy
Warm standby (infrastructure defined in IaC, data replicated or restorable) in a second region as the starting point; decision on active-passive vs backup-restore only depends on approved RPO/RTO and budget. DNS/traffic failover procedure; dependency map (identity, secrets, queues, providers); failback procedure; communications plan.

## 6. Business continuity
- Shop continuity: offline POS within limits (D3204) and paper fallback; branch playbooks; owner contacts.
- Service continuity: incident roles, status page, customer communication templates, support surge plan.
- Third-party failure: provider outage plans for payments, messaging, identity (cached sessions, manual alternatives).
- Staff continuity: on-call rota, access continuity, documentation.

## 7. Roles and procedures
Incident commander, DB lead, platform lead, security lead, communications lead. Runbooks: restore to point in time, regional failover, tenant-level restore, key loss, backup failure, ransomware response. Each runbook has prerequisites, steps, verification, rollback and owner; stored outside the primary platform.

## 8. Verification and metrics
Backup success rate, restore test success and duration, RPO/RTO achieved vs targets, drill findings closure, backup storage growth and cost, immutability checks.

## 9. Security
Backup access separated from production admin; encryption keys managed separately; access logging; periodic access review; backups included in vulnerability and compliance scope; tamper alerts.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3603-OD-01 | RPO/RTO per scenario and budget | Product + Ops + Finance |
| D3603-OD-02 | DR region and strategy | Architect + Ops |
| D3603-OD-03 | Retention periods and legal holds | Legal + Privacy |
| D3603-OD-04 | Tenant-level restore service commitment | Commercial |

## 11. Acceptance criteria
- AC-D3603-01: Restore drills meet or document variance from approved targets.
- AC-D3603-02: Backups are encrypted, immutable and verified.
- AC-D3603-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
