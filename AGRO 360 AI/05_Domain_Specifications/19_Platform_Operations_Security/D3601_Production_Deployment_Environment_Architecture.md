# D3601 — Production Deployment & Environment Architecture

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored design. Cloud provider and region are not selected (ADR-A3: India region approved pending legal/ops review). Sizing is hypothesis until measured. |
| Owner / reviewers | Platform/DevOps lead (owner); Solution architect, Security owner, Finance (cost) |
| Sources | Blueprint V1.0 §13; Technology Specification V2 (Docker, GitHub Actions); Doc 15; ADR-A1, A3, A11 |
| Depends on | ADR-A3 provider decision; D3604 |
| Required before | R0 (staging), R3 (production) |

## 1. Environments
| Env | Purpose | Data | Access |
|---|---|---|---|
| Local | Developer machine via containers | Synthetic | Developer |
| CI | Ephemeral per pipeline run | Synthetic, seeded | Pipeline only |
| Staging | Production-like; UAT; performance and migration rehearsal | Anonymised/synthetic; never production copies | Team + selected reviewers |
| Production | Customer data | Real | Least privilege, audited, break-glass |
Production data and secrets never flow to lower environments. Staging mirrors production topology at smaller scale.

## 2. Reference topology (cloud pooled profile)
```
Users -> CDN/WAF -> Load balancer -> API replicas (stateless, NestJS) -> PgBouncer -> PostgreSQL primary
                                                    |                          \-> read replica (reports/exports)
                                                    +-> Redis (queues, cache, rate limits)
                                                    +-> Object storage (documents, exports; private, signed URLs)
                      Worker pool(s) (outbox relay, notifications, projections, connectors)
                      AI service (Python/FastAPI) in a separate pool, no direct DB write access
                      Observability: collectors -> metrics/logs/traces store -> alerting
```
- Network: private subnets for app, workers, DB, Redis; only the load balancer is public; egress restricted by allow-list through NAT; DB reachable only from app/worker security groups.
- Managed services preferred: managed PostgreSQL (HA, PITR, replica), managed Redis, managed object storage, managed secrets/KMS, container runtime (managed container service first; Kubernetes only on evidence — TECH-024).
- Pools: `api`, `worker-core` (outbox, posting-adjacent), `worker-comms`, `worker-connectors`, `worker-reports`, `ai`; separate scaling and resource limits so reports and AI cannot starve POS.

## 3. Tenancy in infrastructure
Pooled default: shared DB with RLS (ADR-A1); app role without BYPASSRLS; migration role separate. Silo option: dedicated DB (and optionally dedicated workers) provisioned from the same IaC modules with its own connection config in the tenant directory. Noisy-neighbour controls: per-tenant rate limits, query timeouts, job quotas, fair queueing in BullMQ.

## 4. Pipeline (CI/CD)
Pull request → lint, typecheck, unit, integration (real PostgreSQL), architecture tests, contract tests, security scans (dependencies, containers, secrets), migration dry run → build immutable image tagged with commit SHA → deploy to staging automatically → smoke and E2E → manual approval gate → production deploy.
Deployment: rolling or blue/green with health checks; database migrations use expand → migrate → contract and run as a separate controlled step before application rollout; feature flags decouple deploy from release; automated rollback on failed health checks; forward-fix preferred for data changes.

## 5. Configuration and secrets
12-factor config via environment; secrets from the managed secret store, injected at runtime, rotated; no secrets in images, repositories, logs or prompts; connector credentials stored as references; per-environment keys; KMS-managed encryption keys with rotation.

## 6. Data services
- PostgreSQL: HA with synchronous or near-synchronous standby per provider; PITR (WAL archiving) + daily snapshots; cross-region encrypted copy; connection pooling in transaction mode (compatible with `SET LOCAL`); parameter baseline reviewed; autovacuum monitored; partitioning plan for ledgers.
- Redis: not a source of truth; persistence not relied on; eviction policy for cache vs queue separated.
- Object storage: private buckets, tenant prefixes, lifecycle rules, server-side encryption, malware scanning on upload.

## 7. Capacity (hypotheses to measure — D3602/D3703)
Initial footprint: 2–3 API replicas, 2 worker pools, 1 AI instance, primary+replica DB. Reference tenant: ~5 branches × ~5 counters. Scale tests at 10× before launch. Autoscaling on CPU/queue depth with floors. Cost guardrails: budgets and alerts per environment; tags per component.

## 8. Observability
OpenTelemetry traces across API → DB → queue → worker; metrics (RED/USE and business SLIs: invoice commit success, outbox lag, reconciliation drift); structured JSON logs with redaction; dashboards per pool; alerts with owners and runbook links (D2713, D3606).

## 9. Resilience and DR
Multi-AZ for app and DB; health checks; graceful shutdown; timeouts, retries, circuit breakers; backup restore tested monthly; DR region plan and RPO/RTO targets are owner decisions (D3603). Runbooks for failover and restore.

## 10. Compliance posture
Data residency: India region proposed; logging and backups follow the same region policy; vendor/subprocessor list maintained; no compliance certification is claimed.

## 11. Edge and hybrid (later)
Branch edge runtime and sync gateway are described in D3201–D3205; this document adds only the central endpoints and certificates for them.

## 12. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3601-OD-01 | Cloud provider and region (ADR-A3) | Product + Ops + Legal |
| D3601-OD-02 | Managed container service vs self-managed; Kubernetes trigger | Architect |
| D3601-OD-03 | DR region and RPO/RTO | Product + Ops |
| D3601-OD-04 | WAF/CDN provider | Security |
| D3601-OD-05 | Monthly budget ceiling | Finance |

## 13. Acceptance criteria
- AC-D3601-01: Staging deployed from IaC with the topology above; destroy/recreate works.
- AC-D3601-02: Pipeline gates exist and fail on injected violations.
- AC-D3601-03: Restore from backup to a new environment succeeds and is timed.
- AC-D3601-04: Reviewer records decision.

## 14. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
