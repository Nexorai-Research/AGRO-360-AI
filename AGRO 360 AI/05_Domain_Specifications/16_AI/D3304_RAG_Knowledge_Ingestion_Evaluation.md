# D3304 — RAG Knowledge Ingestion & Evaluation

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored design. Source licences and vector-store choice are open. Not approved. |
| Owner / reviewers | AI lead (owner); Agronomy lead, Security owner, Legal |
| Sources | D3301, D3003, D3302; UC-249, 255–256, UC-G13 |
| Depends on | D3301; D3003 |
| Required before | RAG release (R7) |

## 1. Scope
Retrieval-augmented answers over approved knowledge: product label records, published agronomy items (D3003), platform user guides, franchise manuals. Not for answering from the open web or from unreviewed documents.

## 2. Sources and licensing
Source register: owner, licence/permission, allowed uses (internal retrieval, display to farmers, quoting), language, update cadence, sensitivity, tenant scope (global vs tenant). Items without verified permission are excluded. Attribution kept in metadata and shown in citations.

## 3. Ingestion pipeline
Acquire → validate (type, size, malware) → extract text/structure (OCR when needed) → clean → chunk by semantic/section boundaries with overlap rules → attach metadata (source id, version, language, crop, stage, region, product, sensitivity, tenant id, effective/expiry dates) → embed → index → publish. Re-ingestion on version change; retired items deleted from the index and logged; each chunk traces to source version and page/section.

## 4. Retrieval
Hybrid search (keyword + vector) with **mandatory metadata filters**: tenant, language, status = PUBLISHED, in-date, applicability (crop/stage/region) when provided. Re-ranking; top-k limit; minimum relevance threshold below which the system answers "no approved source". Access control enforced at query time with the caller's scope.

## 5. Answer generation
Prompt template instructs: answer only from provided passages; cite passage ids; say when insufficient; no dosage/usage invention; safety notes included when product context present; output validated (citations must exist; quoted text must match the source within tolerance). Regulated/safety-critical topics (T3) route to human review per D3301 rather than being answered autonomously.

## 6. Freshness and lifecycle
TTL and review dates enforced; scheduled re-index; change feed from D3003; stale items hidden; index rebuild procedure and drift check (sampled documents vs source).

## 7. Evaluation
Golden question sets per domain and language curated with experts: retrieval metrics (recall@k, precision@k, MRR), answer metrics (citation accuracy, groundedness, completeness, refusal correctness), safety tests (adversarial prompts, prompt injection inside documents, cross-tenant probes, out-of-scope questions), regression suite on each ingestion/model/prompt change; human expert audit of random samples; thresholds set by AI lead and agronomy lead before release.

## 8. Security
Documents treated as untrusted; sanitised; prompt-injection defences (delimiting, instruction hierarchy, output validation); tenant isolation in indexes (separate collections or enforced filters, tested); PII excluded from global corpus; audit of queries and retrieved sources; rate limits.

## 9. Operations
Monitoring: no-answer rate, citation failures, latency, cost, user feedback, stale-source count; incident path for wrong answers (D3307) with ability to remove a source immediately.

## 10. Tests
Metadata filter enforcement; retired-item removal; cross-tenant leakage tests; injection corpus; citation validation; refusal when no source; multilingual retrieval; index rebuild equivalence.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3304-OD-01 | Source set and licences | Product + Legal |
| D3304-OD-02 | Vector store (pgvector vs dedicated) — benchmark | Architect |
| D3304-OD-03 | Release thresholds per metric | AI lead + Agronomy lead |
| D3304-OD-04 | Languages at launch | Product |

## 12. Acceptance criteria
- AC-D3304-01: Every answer carries valid citations or an explicit "no approved source".
- AC-D3304-02: Cross-tenant and injection tests pass.
- AC-D3304-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
