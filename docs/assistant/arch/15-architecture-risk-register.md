# 15 Architecture Risk Register

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

| ID    | Risk                                                                             | Likelihood | Impact | Decision record   | Mitigation direction                                    |
| ----- | -------------------------------------------------------------------------------- | ---------- | ------ | ----------------- | ------------------------------------------------------- |
| XR-01 | A second assistant path or service duplicates guards and capabilities            | M          | H      | ADR-AR-01         | Single gateway; fitness test                            |
| XR-02 | Divergent tool and approval mechanisms; chat writes without server-side approval | H          | H      | ADR-AR-05, 06, 07 | Unified catalogue; server-side approval                 |
| XR-03 | Inline turn logic and very large files raise change risk                         | M          | M      | ADR-AR-01, 02     | Characterization tests first; orchestrator extraction   |
| XR-04 | Prompt injection through records, documents, images, retrieved text or screens   | H          | H      | ADR-AR-04         | Untrusted-data rule, no chained writes, injection evals |
| XR-05 | Model output mistaken for authorization                                          | L          | H      | ADR-AR-04         | Server-side checks every call                           |
| XR-06 | Cross-tenant or cross-user leakage via context, caches, memory or knowledge      | L          | H      | ADR-AR-14         | Isolation tests; cache key rule                         |
| XR-07 | Voice errors change amounts; third-party speech processing exposure              | M          | M      | ADR-AR-12         | Read-back; tap confirmation; notice and consent         |
| XR-08 | Conversation and memory create a sensitive dataset without policy                | M          | H      | ADR-AR-09         | Decide PD-07 before storage                             |
| XR-09 | UI safety unverified: rendering, offline caching, accessibility                  | M          | M      | ADR-AR-01         | Audit before MVP                                        |
| XR-10 | Per-instance limits, caches and scheduler under multiple instances               | M          | M      | ADR-AR-13         | Topology decision                                       |
| XR-11 | Drift between server tool list, browser executors and evals                      | M          | M      | ADR-AR-05         | Parity test                                             |
| XR-12 | Optional visuals degrade or block the core                                       | L          | M      | ADR-AR-12         | Adapter isolation, switch off test                      |
| XR-13 | Missing owner read ports; reads broader than needed                              | M          | M      | ADR-AR-08         | Owner requests; tool-level permissions                  |
| XR-14 | Language quality uneven beyond the four targets                                  | M          | L      | ADR-AR-02         | Evaluate; state unsupported                             |
| XR-15 | Proactive noise; no real outbound provider                                       | M          | L      | ADR-AR-11         | In-app only; dismissal; limits                          |
| XR-16 | Dependence on an external reasoning service: terms, availability, cost           | M          | M      | ADR-AR-03         | Port; offline mode; quota                               |
| XR-17 | Bypass of financial or inventory invariants through direct writes                | L          | H      | ADR-AR-06         | No direct SQL; fitness test; module endpoints only      |
| XR-18 | Audit gaps: no hash chain, no general retention policy                           | M          | M      | ADR-AR-09         | Owner decision PD-10                                    |
| XR-19 | Stale authorization after role change (cache window)                             | L          | M      | ADR-AR-04         | Re-check at execution through owning endpoint           |
| XR-20 | Scope creep from requests for excluded verticals                                 | L          | L      | ADR-AR-15         | Scope decision recorded                                 |

## Security risks

XR-02, XR-04, XR-05, XR-06, XR-07, XR-08, XR-17, XR-19.

## Dependency risks

XR-10 (deployment topology), XR-13 (owner read ports), XR-16 (external reasoning), plus the M14 provider (mock) for outbound proactive delivery and M16 maturity (sandbox-grade).
