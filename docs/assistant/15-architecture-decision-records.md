> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 15 Architecture Decision Records (proposed)

Format follows `docs/adr/*.md`. All are **Status: proposed**; none is accepted. If accepted they should be moved to `docs/adr/` with the next number (last existing: 0021).

---

## ADR-AS-001 One assistant path, extended not replaced

Context: an assistant exists (`/assistant/chat*`, tools, panel, guard, logging, evals). `web-ar-assistant.md` already notes a second path would bypass screening and the usage record.
Decision: all assistant capability goes through `/assistant/*` and the orchestrator; no direct browser-to-model calls; no parallel registry, limiter, log or approval mechanism.
Consequences: refactor of the controller into thin edge + orchestrator; an architecture test that only one module calls the model endpoint.

## ADR-AS-002 Follow the real stack

Context: the brief names React, Vite, Bun, Turborepo; the repo is npm, NestJS, plain JS (CR-013..015).
Decision: new code uses Node/TypeScript type stripping, NestJS controllers, `pg` + SQL migrations, plain-JS browser modules, `node:test`.
Consequences: no framework, bundler or workspace tool is added; any migration of the stack is a separate decision outside this programme.

## ADR-AS-003 The model proposes, the API disposes

Context: today the server never executes tools; the browser does so with the person's token.
Decision: keep that. Reads and UI tools execute in the browser. Write tools use a server proposal + approval token + owning-module port. The model never receives credentials and never calls modules directly.
Consequences: no service identity for the assistant; permissions equal the user's; execute re-checks permissions.

## ADR-AS-004 Provider port with Anthropic block format as the internal format

Context: provider code is inline; Anthropic blocks are already used end to end.
Decision: introduce `ModelProvider` (pure types in `modules/ai`, adapters in the API layer); blocks stay the internal format; a mock adapter is mandatory; no vendor SDK in modules.
Consequences: second vendor possible later by translation; usage and latency recorded per turn.

## ADR-AS-005 One risk scheme and one tool catalogue

Context: chat tools and the M15 action registry have different controls.
Decision: a single `ToolMeta` catalogue in `modules/ai` with tier, permissions, executor and confirmation mode; tiers are the D3301 T0..T3 + PROHIBITED of ADR 0018; L4 stays rejected.
Consequences: the chat `TOOLS` list is generated from or checked against the catalogue; drafts only; posting, payments, tax and payroll are never assistant executions.

## ADR-AS-006 Context before retrieval; keyword before vectors

Context: the context engine exists and is unwired; no vector store exists; the knowledge to retrieve (agronomy) is regulated content with a sign-off process.
Decision: ground business answers in the context engine and owner ports first (Phase 5). For knowledge, start with approved-source retrieval using metadata and keyword search in PostgreSQL; adopt pgvector only if measured recall requires it (decision R-05). `services/ai` stays a placeholder until a concrete need is approved.
Consequences: RAG delivery depends on approved content, not on infrastructure.

## ADR-AS-007 Privacy by default for conversation and memory

Context: today nothing is stored beyond a hash-and-counts decision log; the product is multi-tenant with personal data.
Decision: conversation persistence and memory are opt-in per franchise and per user, off by default, with expiry, user-visible deletion, no storage of restricted-class data, and RLS plus user filter.
Consequences: Phase 3 and 8 need owner retention decisions (R-06); eval and debugging rely on anonymised, consented samples.

## ADR-AS-008 Voice is a port; browser voice remains the default

Context: voice works in the browser with no server audio; quality is unmeasured; server voice adds vendor, cost and privacy exposure.
Decision: define `Stt`/`Tts` ports; keep Web Speech and `speechSynthesis` as defaults; server voice only after decision R-04 and a measured need; writes by voice need a tap confirmation.
Consequences: Phase 7 is measurement and safety first, new vendors second.
