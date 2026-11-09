# ADR 0014 - M15 AI & Intelligence, slice 1

Status: proposed. Issue #49.

## Context

The module DAG makes M15 a consumer: `allowedImports.M15 = []` and the core never calls it. It still needs other modules' data.

## Decision

- `modules/ai` holds pure engines (seasonal forecast, anomaly scoring, basket suggestions) over plain numbers. It has no database access and imports no module.
- Data reaches it through the API layer (`apps/api/src/ai.controller.ts`), which calls the other modules' public ports and passes the result in. Slice 1 adds one port: M05 `monthlyDemand`.
- Every result is a suggestion. Nothing is saved, posted or changed by M15.
- Routes reuse the existing `inventory.view` permission; a dedicated `ai.*` permission family is deferred until the first screen needs one (it touches the identity catalogue and its tests).
- Model-based (LLM) features are not part of this slice (M15-OD-02).

## Consequences

The engines are unit-testable without a database and cannot break tenant isolation. Each new feed needs a public port on the owning module, which keeps the DAG intact.
