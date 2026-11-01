# Architecture conformance & technical-debt register (extract for the repository)

Process and ownership: see documentation pack D3804. This file records deviations and debts that exist **in code**; design-time risks CR-001…CR-012 are in D3804.

| ID | Type | Description | Rule / ADR | Severity | Owner | Opened | Review by | Mitigation / plan | Status |
|---|---|---|---|---|---|---|---|---|---|
| CR-013 | Deviation | Single package + subpath imports instead of Bun workspaces + Turborepo | TECH-015 / ADR 0001 #1 | Low | Architect | 2026-11-01 | API slice | Split into workspaces when a second deployable needs separate dependencies | Open |
| CR-014 | Deviation | `pg` + SQL instead of Drizzle ORM | TECH-006 / ADR 0001 #3 | Low | Architect | 2026-11-01 | Before R1 breadth | Introduce Drizzle for typed queries only if it adds value; migrations stay SQL | Open |
| CR-015 | Deviation | `node:test` instead of Vitest | TECH-017 / ADR 0001 #4 | Low | QA lead | 2026-11-01 | Before R1 | Keep if sufficient; contract/property tooling to be chosen (D3702-OD-02) | Open |
| CR-016 | Debt | NestJS API, authn/z (OIDC), outbox relay worker, OpenAPI generation not yet implemented | TECH-001, SAD §5, §9 | Medium | Engineering lead | 2026-11-01 | Next slice | Build as thin adapters over existing use cases | Open |
| CR-017 | Debt | Tax is a stub (0); credit tender not supported; no returns/cancellation flows | D2706/D2801 | Medium | Product | 2026-11-01 | R3 | Tax engine (D3102) after jurisdiction decision; credit with M09 | Open |
| CR-018 | Debt | Audit rows carry a per-row hash but no chain | D3604 / SAD §10 | Low | Security | 2026-11-01 | Finance audit slice | Add per-tenant hash chain with verification job | Open |
| CR-019 | Debt | Fiscal-year label function uses April–March convention | D3102, ADR-A9 | Low | Finance | 2026-11-01 | Jurisdiction decision | Make configurable per tenant | Open |
| CR-020 | Debt | Costing = weighted average per batch balance row (not per SKU/warehouse across batches) | ADR-A8 (pending confirmation) | Medium | Finance | 2026-11-01 | Before R2 | Confirm method; add CostingStrategy port | Open |
