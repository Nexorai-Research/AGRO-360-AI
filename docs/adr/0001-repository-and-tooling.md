# ADR 0001 — Repository layout and R0 tooling

Date: 2026-11-01 | Status: Accepted for R0 (revisit at the API slice) | Deciders: architect (proposal); owner approval of the architecture baseline covers the design, this ADR records implementation-level tooling choices.

## Context

Technology Specification V2 selects NestJS, Bun workspaces + Turborepo, Drizzle ORM, Vitest. The R0 walking skeleton needs to prove the architecture's invariants (tenant isolation, ledgers, idempotency, concurrency) with the fewest moving parts. This machine has Node 24 and Docker; Bun is not installed.

## Decisions

| #   | Decision                                                                                                         | Reason                                                                                                                                                                                                               | Deviation from Technology Spec V2                |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1   | Single `package.json`; module folders instead of workspace packages; Node subpath imports (`#kernel`, `#org`, …) | Zero build step; the import map doubles as the module public-port mechanism; split into workspaces when a second deployable needs its own dependencies                                                               | Yes (TECH-015: Bun workspaces + Turborepo)       |
| 2   | npm + Node 24 type stripping (`.ts` run directly); `tsc --noEmit` for type safety; `erasableSyntaxOnly`          | No compiler/bundler needed for the skeleton                                                                                                                                                                          | Yes (tooling only)                               |
| 3   | Plain `pg` + reviewed SQL instead of Drizzle for R0                                                              | RLS, triggers, constraints are SQL anyway; the unit-of-work and tests exercise them directly. Drizzle can be introduced for typed queries without changing migrations                                                | Yes (TECH-006: Drizzle) — deferred, not rejected |
| 4   | `node:test` instead of Vitest                                                                                    | No dependency; sufficient for DB-centric integration tests                                                                                                                                                           | Yes (TECH-017) — deferred                        |
| 5   | NestJS API not yet created                                                                                       | HTTP, authn/z and OpenAPI are the next slice; the domain/use-case code is framework-free by design so Nest becomes a thin adapter (decorators need a compile step; add `@swc/core` or `tsc` build when Nest arrives) | Deferred (TECH-001 stands)                       |
| 6   | Local PostgreSQL 16 in Docker on port 5433                                                                       | Avoids clashing with other local databases; mirrors "managed PostgreSQL" semantics (RLS, triggers)                                                                                                                   | None                                             |

## Consequences

- Tooling deviations are recorded in `docs/architecture/conformance-register.md` (CR-013…CR-016) with a review point.
- When Nest/Drizzle/Vitest are adopted, tests and migrations stay valid: migrations are plain SQL; tests assert behaviour through the module public ports.
