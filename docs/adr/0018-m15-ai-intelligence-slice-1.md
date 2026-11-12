# ADR 0018 - M15 AI & Intelligence, slice 1

Status: proposed. Branch 72-m15-ai-intelligence. Source: M15 module pack (UC-249..270, UC-371..390), D3301, D3305, and the proposed "M15 Game-Changing AI Documentation v1" (D01..D22, 11 Nov 2026).

## Context

The module DAG makes M15 a consumer (`allowedImports.M15 = []`, the core never calls it, `consumersNeverCalledByCore`). M13 already solved the same problem: the module holds pure engines and the API layer wires other modules' public ports into it (ADR 0016). The proposed documentation package is a strategic proposal. It does not amend approved UC / feature IDs, releases or ownership.

## Decision

1. **Keep the DAG unchanged.** M15 imports no module. The API layer (`apps/api/src/ai.controller.ts`) reads other modules through their public ports and hands plain data to the M15 engines. Writes go back out the same way (for slice 1: a requisition DRAFT through the M06 port). This avoids adding M15 edges to M05..M10 and keeps `boundaries.test.ts` valid.
2. **Slice 1 scope** (the vertical slice of D01 section 9): foundation (typed tool registry, approval token bound to the payload hash, audit and decision provenance, kill switch, quota metering) then stockout prediction, reorder recommendation, approval, requisition draft, outcome tracking. Seasonal-naive baseline first; an "insufficient data" state instead of a made-up number.
3. **One risk scheme**: D3301 tiers T0..T3 plus Prohibited. The autonomy levels L0..L3 of D01 are only a mapping onto it. **L4 "bounded automation" is rejected**: AI stays advisory by default.
4. **Schema `ai`**, row-level security like the other modules, additive migrations only. Table names have no `ai_` prefix (the schema is already `ai`).
5. **Events** use the repo's PascalCase names (`RecommendationCreated`, `ApprovalGranted`, `DriftDetected`, `OCRCompleted`), not dotted names.
6. **Permissions** are `ai.<resource>.<verb>` (directory `ai` is already mapped to M15).
7. **Not in slice 1** (deferred or rejected): Pharma / School / Food packs (no domain modules exist); F09 workflow marketplace (no UC, overlaps M16 / M14); F15 cross-tenant benchmarking (needs privacy review and new IDs, conflicts with the RLS rule); camera shelf stock (UC-G16), heatmaps (UC-G11/G12); voice (R8). Agri advisory UC-254..257 waits for expert-reviewed knowledge.

## Open items (owners to confirm)

- M15-OD-01: UC-371, 373, 379..381 are listed under M13 in the blueprint (section 5.1) but under M15 in the M15 pack. Pick the owner.
- M15-OD-02: UC-264 (multilingual search) is R5; schedule it outside this slice.
- M15-OD-03: who owns AI usage and cost metering for M13 `ai_usage_cost` and UC-225 (M15 or M01).
- M15-OD-04: UC-G15 is missing from the gap-UC numbering; D22 mappings of F03 (UC-376, 386) and F11 (UC-G16) are wrong.
- M15-OD-05: forecast runtime: in-process engine or the FastAPI service of the blueprint.

## Consequences

The first slice needs no DAG change and no change to the core modules except two public read ports (stock position, sales history) and one draft port (M06 requisition). Every number the AI shows carries its source, time window, model and policy version, or it says "insufficient data".
