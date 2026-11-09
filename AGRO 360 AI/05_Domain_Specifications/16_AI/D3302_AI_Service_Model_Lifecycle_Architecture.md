# D3302 — AI Service & Model Lifecycle Architecture

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored architecture. Technology choices are candidates (Python/FastAPI, OpenAI Agents SDK + MCP, scikit-learn/XGBoost/PyTorch, pgvector under evaluation). Not approved. |
| Owner / reviewers | AI lead / architect (owner); Security owner, DevOps lead, Data architect |
| Sources | Technology Specification V2 §3; Doc 11, 12; D3301; Blueprint V1.0 §11 |
| Depends on | D3301; data platform |
| Required before | AI platform build (R7) |

## 1. Components
| Component | Role |
|---|---|
| AI Gateway (NestJS) | Single entry for AI features: authn/z, tenant scope, quotas, risk tier, logging, routing to services/providers |
| Agent orchestrator + Tool registry | Runs assistant plans; tools are typed domain commands/queries exposed via MCP/HTTP with schemas (D3305) |
| Prediction service (Python/FastAPI) | Forecasts, scoring, anomaly detection; batch and online endpoints |
| Document intelligence (Python) | OCR/classification/extraction pipelines |
| Retrieval service | Indexing and retrieval over approved knowledge (D3304) |
| Model registry | Versions, metadata, metrics, lineage, status (candidate/champion/retired) |
| Feature layer | Reproducible feature sets built from read replicas/snapshots; point-in-time correct |
| Evaluation & monitoring | Offline evaluation harness; online metrics, drift, cost |
| Provider adapters | External LLM/OCR providers behind interfaces |

## 2. Boundaries
AI services have **no credentials to the OLTP database write path**; they read features from replicas/snapshot stores and act only by calling the Gateway's tool APIs, which call domain commands with the user's scoped identity and approval token. Per-tenant isolation in features, indexes and caches. AI workloads run in separate pools with quotas and timeouts so POS is never affected.

## 3. Model lifecycle
1. **Use-case card** (D3301) → data contract → dataset snapshot (immutable, hashed, lineage recorded).
2. **Train** in reproducible environments (pinned versions, seeds, code commit) → **evaluate** against baselines with time-based splits (D3306) → register candidate with metrics.
3. **Approve** per tier (D3301) → **deploy** as shadow → canary → champion; per-tenant or global model decisions explicit (no silent cross-tenant training).
4. **Monitor** (D3307): data drift, prediction drift, accuracy against outcomes, latency, cost, unsafe output rate.
5. **Retrain/roll back**: scheduled or triggered; rollback to previous champion in minutes; retire models with archival of artefacts and logs.

## 4. Inference API patterns
Batch jobs (nightly forecasts), online scoring (low latency, cached), asynchronous jobs for OCR with status polling; idempotent job ids; structured responses including model version, confidence/intervals, data sufficiency flag, explanation fields; timeouts and fallbacks to "no suggestion".

## 5. LLM usage rules
Prompts from versioned templates; inputs sanitised and treated as untrusted; retrieved content delimited and sourced; outputs validated against schemas (JSON schema/tool schema); no free-form execution; token and cost budgets per tenant; PII minimisation and redaction before provider calls; provider choice via adapter (ADR-A14); caching only where safe.

## 6. Versioning and compatibility
Semantic versions for models, prompts, tools, feature sets; compatibility matrix; contract tests between TypeScript Gateway and Python services; schema registry shared in `packages/contracts`.

## 7. Infrastructure
Containers; GPU only if justified by use case; autoscaling by queue depth; artefact store (object storage) with encryption; secrets via vault; separate observability dashboards; cost tags per use case.

## 8. Security
Service identities with least privilege; network isolation; signed model artefacts; model/package supply-chain scanning; audit of model changes; red-team tests for prompt injection and data exfiltration.

## 9. Tests
Contract tests; reproducibility test (same snapshot + code → same metrics within tolerance); shadow vs champion comparison; rollback drill; tenant isolation for features/retrieval; timeout/fallback behaviour; cost limit enforcement.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3302-OD-01 | Hosting of LLM/OCR (provider vs self-hosted) | AI lead + Legal |
| D3302-OD-02 | Registry/feature store tooling | AI lead |
| D3302-OD-03 | pgvector vs dedicated vector store | Architect |
| D3302-OD-04 | Per-tenant vs global models | AI lead + Legal |

## 11. Acceptance criteria
- AC-D3302-01: AI services cannot write to OLTP tables (verified by DB roles).
- AC-D3302-02: Model deploy/rollback drill completed.
- AC-D3302-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
