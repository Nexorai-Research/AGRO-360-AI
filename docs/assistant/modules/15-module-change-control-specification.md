# 15 Module Change Control Specification

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

## 1. Ownership and approval

| Change                                                     | Approver                                                                                  |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Inside a module, no contract effect                        | Module owner                                                                              |
| Contract change (any INT or operation)                     | Module owner and every consumer owner; Security Lead if a security requirement is touched |
| New edge or cycle risk                                     | Architecture owner after the dependency test                                              |
| Change to a business module's interface or rule            | That business module's owner; the assistant files a request, never edits                  |
| Tool catalogue change                                      | M15 owner with Security Lead for tiers D and C                                            |
| Change to tiers, approval rules or the never-executed list | Owner decision (recorded in `decisions/`)                                                 |

## 2. Version compatibility [P, decision MD-02]

1. Every contract carries a version `major.minor`.
2. Additive change (new optional field, new error code documented as optional for consumers, new operation) is a minor change and backward compatible.
3. Removing or renaming a field, changing meaning, tightening validation, or changing an error contract is a major change and needs a new contract version and consumer agreement.
4. Consumers must ignore unknown fields and treat unknown error codes as a generic failure.
5. Two versions may coexist during a migration window; the window and the removal date are written in the change record.

## 3. Deprecation

A deprecated operation or tool is marked in the registry (MOD-008), still works for one release, emits a warning in telemetry, and is removed only after all consumers confirm migration. Tools carry a version recorded in audit.

## 4. Backward compatibility rules

Existing `/assistant/chat` and `/assistant/chat/stream` behaviour is pinned by characterization tests and must not change without an approved change record. Existing business module contracts are never altered by assistant work.

## 5. Integration change management

1. Open a change record naming the contract, the reason, the impact on each consumer and the tests.
2. Run the dependency test (no new cycle, no undeclared edge) and the contract tests of both sides.
3. Obtain approvals per section 1.
4. Release behind the existing switches; keep the previous version available until the window closes.
5. Record the outcome; unresolved issues become decisions with IDs once.

## 6. Forbidden

A module silently modifying another module's internal implementation or business rules; editing the module DAG without the existing change process; adding an assistant dependency to a business module; bypassing the catalogue to call a business service.
