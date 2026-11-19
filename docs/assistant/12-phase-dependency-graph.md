> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 12 Phase Dependency Graph

**The approved 12-phase roadmap was not found in the repository [U].** The phases below are **proposed by this baseline**, ordered by technical dependency, sized to extend the existing assistant. Rename or re-map them to the approved roadmap when it is supplied. Nothing below is started.

## 1. Phases

| #   | Phase                          | Outcome                                                                                                                           | Schema                     | Depends on        |
| --- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------- |
| 1   | Contracts and refactor plan    | Frozen contracts (`06`), tool catalogue unification plan, response `contractVersion`, characterization tests of current behaviour | none                       | baseline approval |
| 2   | Provider port and orchestrator | `ModelProvider`, adapters moved (Anthropic, CLI, mock), `AssistantOrchestrator`, usage recorded, shared rate limiter              | none (maybe usage columns) | 1                 |
| 3   | Conversation persistence       | opt-in conversation/message tables, retention, deletion                                                                           | C3 migration               | 2                 |
| 4   | Unified tools and approvals    | one catalogue, server-side proposal/execute for writes, tiers, caps, G1 closed                                                    | C3 (`ai.proposal`)         | 1, 2              |
| 5   | Business context grounding     | ContextBuilder from `/context/ai`, sources/citations in `done`, freshness wording                                                 | none                       | 2                 |
| 6   | Text experience hardening      | streaming default, safe rendering, i18n of assistant strings, real-usage eval cases, API-provider baseline                        | none                       | 2, 5              |
| 7   | Voice v2                       | STT/TTS ports, confirm-before-write for voice args, sentence-level speaking, measured cycle time; server voice only if decided    | none                       | 2, 4              |
| 8   | Memory                         | consented memory, tools remember/forget, admin controls, expiry job                                                               | C3                         | 3, 4              |
| 9   | Knowledge and RAG              | knowledge store, ingestion from approved agronomy/product/policy sources, citations, evaluation set                               | C3 (+ vector decision)     | 3, 5, R-05        |
| 10  | Multimodal                     | attachments routed to OCR/shelf/crop tools, camera flow                                                                           | none/small                 | 4, 7              |
| 11  | Proactive assistant            | digests, alerts and reminders surfaced in-assistant, M14 drafts, scheduled jobs under stored scope                                | maybe C3                   | 5, 8              |
| 12  | Hardening and rollout          | SLOs, dashboards, kill-switch drill, load test, security review, pilot tenants, runbook, acceptance record                        | none                       | all               |

## 2. Dependency graph

```mermaid
graph TD
  P1[1 Contracts + refactor plan] --> P2[2 Provider port + orchestrator]
  P1 --> P4[4 Unified tools + approvals]
  P2 --> P3[3 Conversation persistence]
  P2 --> P4
  P2 --> P5[5 Business context grounding]
  P2 --> P6[6 Text hardening]
  P5 --> P6
  P2 --> P7[7 Voice v2]
  P4 --> P7
  P3 --> P8[8 Memory]
  P4 --> P8
  P3 --> P9[9 Knowledge / RAG]
  P5 --> P9
  P4 --> P10[10 Multimodal]
  P7 --> P10
  P5 --> P11[11 Proactive]
  P8 --> P11
  P6 --> P12[12 Hardening + rollout]
  P7 --> P12
  P8 --> P12
  P9 --> P12
  P10 --> P12
  P11 --> P12
```

## 3. Critical path and parallelism

Critical path: 1 -> 2 -> 4 -> 8 -> 11 -> 12 (writes and memory are the riskiest). After Phase 2, phases 3, 4, 5 can run in parallel by different people. Phases 6 and 7 are UI-heavy and can run beside 8 and 9. Phase 9 is blocked by decision R-05 and by availability of expert-approved content (sign-off process exists in `M15-agronomy-signoff.md`).

## 4. Cross-phase rules

1. Each phase ships behind an `ai.setting` switch, default off, and can be disabled without redeploy.
2. Each phase ends with an evidence report (`docs/assistant/evidence/phase-NN.md` proposed) and waits for owner acceptance; nothing is "ACCEPTED" by the author.
3. A phase that needs a migration states its number at kickoff; numbering conflicts have already happened once (`0076` vs `0077`, PROMPT_12 s2), so the migration number is claimed after merging `main`.
4. No phase may add a module-DAG edge; if one seems needed, stop and raise an ADR (`dag-change-control.test.ts` enforces).
5. Already built and to be preserved, not rebuilt: text chat + streaming, browser voice, avatar, page control, offline fallback, eval harness, decision log.
