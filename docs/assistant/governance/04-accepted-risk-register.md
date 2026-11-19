# 04 Accepted Risk Register

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

Rule: a risk is ACCEPTED only when an authorised owner or an existing approved register records the acceptance. **No new risk has been accepted by the owner during this initiative as of 2026-11-18.** The entries below are inherited acceptances that already exist in the repository's own register and are relied upon, not new acceptances.

| ID    | Risk                                                                                     | Acceptance basis                                                                                           | Conditions of acceptance                                                                   | Review trigger                                  | Owner              |
| ----- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------- | ------------------ |
| AC-R1 | Stale authorization window: per-instance access cache of seconds (SI-11, TH-24)          | Existing accepted debt `CR-026` in `docs/architecture/conformance-register.md`                             | Writes re-check permission at execution through the owning endpoint; short approval expiry | Any change of cache time or deployment topology | Security Lead      |
| AC-R2 | Inherited cross-schema SQL reads, including M15 to M02, M03, M04 (KC-11)                 | Existing debts `CR-53`, `CR-70`, `CR-75`, `CR-87`                                                          | The assistant adds no cross-schema SQL; fitness test forbids it                            | Any assistant code that reads business tables   | Architecture owner |
| AC-R3 | Audit rows carry a per-row hash but no chain; no general audit retention (part of SI-04) | Existing debts `CR-018`, `CR-024` (the **assistant-level** decision on a chain is still REQUIRES APPROVAL) | Append-only enforcement and restricted privileges stay                                     | Owner decision PD-10                            | Security Lead      |

## Candidates proposed for owner acceptance (not accepted)

| Candidate                                                       | Why it could be accepted                                | What the owner would accept                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| VF-08 (deferred test definitions)                               | Test definitions can arrive with the first work package | That voice and UI work cannot be accepted until performance and accessibility tests exist |
| VF-17 (shortened paths)                                         | No effect on meaning                                    | That references stay imprecise until a documentation pass                                 |
| Residual threat ratings of Medium after mitigation (27 threats) | Mitigations are specified                               | That residual Medium risk remains until mitigations are implemented and tested            |

No Critical or High risk is proposed for acceptance.
