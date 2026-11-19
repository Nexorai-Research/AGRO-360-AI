# 13 Integration Testing Strategy

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

Integration tests use real modules on the disposable database cluster (never the development database) [V `db:test:up`]; only the reasoning capability and message delivery are stand-ins. Order follows the integration sequence in `08`.

## 1. Integration suites

| ID    | Flow                             | Contracts covered                                              | Must prove                                                                                          |
| ----- | -------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| IT-01 | Read turn                        | INT-01, INT-08, INT-12, INT-17, INT-09, INT-15, INT-13, INT-20 | Question answered with source and time; audit row written                                           |
| IT-02 | Guarded turn                     | INT-01, INT-08                                                 | Switch off, quota and limit each stop the turn with the specific message; guard outage fails closed |
| IT-03 | Denied tool                      | INT-14, INT-13, INT-24, INT-25                                 | Role without permission is refused at proposal and at execution                                     |
| IT-04 | Confirmed write (record payment) | INT-14, INT-15, INT-21, INT-20, INT-22, INT-23, INT-24, INT-25 | Approval bound to payload; tamper, replay, expiry fail; result re-read; audit and outcome recorded  |
| IT-05 | Draft from advice                | INT-15, INT-19                                                 | Draft saved with DRAFT status in the owning module, never posted                                    |
| IT-06 | Context grounding                | INT-09                                                         | Figures equal owner reports; denied and stale elements change wording                               |
| IT-07 | Provider failure                 | INT-12, INT-17, INT-30                                         | Offline mode and message; no provider text shown                                                    |
| IT-08 | Voice turn                       | INT-01, INT-02, INT-03, INT-06, INT-07                         | Read-back before use; interruption aborts; typing fallback                                          |
| IT-09 | Attachment to draft              | INT-16, INT-18, INT-19                                         | Confirmation required; injection text ignored; provider off refusal                                 |
| IT-10 | Memory lifecycle                 | INT-04, INT-10, INT-26                                         | Consent, expiry, delete-all, isolation across users and tenants                                     |
| IT-11 | Knowledge answer                 | INT-11                                                         | Cited approved source or decline; unapproved, expired, cross-tenant probes return nothing           |
| IT-12 | Proactive notice                 | INT-05, INT-27, INT-28, INT-29                                 | Audience by permission and scope; dedupe; dismissal; stored scope revalidated                       |
| IT-13 | Interrupted execution            | INT-15, INT-22, INT-23                                         | Timeout leaves state read back and reported; no blind retry                                         |

## 2. Coverage

Contracts exercised by at least one integration suite: 30 of 30. Contracts exercised only by contract tests: none.

## 3. Environments and rules

| Rule              | Detail                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Database          | Disposable cluster only; forced RLS active; migrations applied from empty                                |
| Identity          | Test users per role including territory-limited and branch-limited                                       |
| Reasoning         | Scripted stand-in; recorded malformed and truncated outputs                                              |
| Clock             | Controlled to test expiry and freshness                                                                  |
| Failure injection | Stand-in modules that time out, reject or return partial                                                 |
| Dependency test   | A test reads the contracts and fails on a cycle or on an undeclared edge                                 |
| End to end        | Use cases AUC-01 to AUC-15 (MVP) through the stack with the stand-in; device and voice checks are manual |
| CI placement      | Contract and unit tests in the required gate; integration in the post-merge gate (decision MD-08)        |
