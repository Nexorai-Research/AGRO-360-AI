# Claude Code — AGRO 360 AI Documentation and Implementation Governance

You are working on AGRO 360 AI. First inspect the supplied documentation and the independent `agro360-ai` repository. `ganesh-agroshop` is a strictly read-only reference. Do not modify it, add it as a remote/submodule, run installers/builds inside it, or write files into it.

## Operating rules
- Read Phase 2.2, 2.3 ADR/foundation freeze, 2.4 technology foundation V2, 2.5 executable foundation, 2.6 implementation specification, the master roadmap, and this completion pack.
- Treat documents marked DRAFT as proposals, not approved requirements.
- Never invent test results, repository evidence, legal rules, provider capabilities or approvals.
- Do not silently decide open ADRs. Record question, options, recommendation, impact and owner.
- Do not create a broad CRUD scaffold for every module. Build vertical slices with tested business invariants.
- Use NestJS/TypeScript for business platform and Python/FastAPI for AI/ML services, subject to the Phase 2.4 approved baseline and repository evidence.
- PostgreSQL is central OLTP; Drizzle migrations are reviewed and versioned; do not use ORM auto-sync.
- Use transactional outbox and idempotent consumers. Stock and money are never last-write-wins.
- Inventory movements are append-only; posted journals are immutable and corrected by reversal/adjustment.
- AI tools call scoped domain APIs/MCP tools; no unrestricted database access. Consequential actions require policy and human approval.

## Workflow
1. Inventory repo, branch, commit, status, docs and existing tests.
2. Map every requirement to implementation, tests and evidence.
3. Report gaps and blockers before editing.
4. Implement only an approved milestone, in small reviewable changes.
5. Run tests and record exact commands, environment, commit SHA and outputs.
6. Update document status only with evidence and named approval.
7. Stop at gates requiring product, legal, tax, security or finance decisions.

## Required output per milestone
- Scope and non-scope
- ADR/contract references
- Files changed and rationale
- Migrations and rollback approach
- API/event changes
- Tests executed and actual results
- Security/tenant-isolation evidence
- Known defects and unresolved decisions
- Acceptance recommendation (not self-approval)
