# 17 Security Acceptance Criteria

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

## 1. Phase verification gate (Prompt 04 s21)

| #   | Check                                                              | Result        | Evidence                                                                           |
| --- | ------------------------------------------------------------------ | ------------- | ---------------------------------------------------------------------------------- |
| 1   | Identity boundaries are documented                                 | PASS          | `02`: verified token validation, session lifecycle, propagation, gaps              |
| 2   | Authorization requirements are explicit                            | PASS          | `03`: 8 levels, 20 capabilities, role table; SEC-AZ-*                              |
| 3   | Tenant isolation is addressed                                      | PASS          | `04`: mechanisms, 11 boundaries, 7 test scenarios                                  |
| 4   | AI-specific threats are modeled                                    | PASS          | `05`, `12`: 12 threats in AI categories, 12 defensive controls                     |
| 5   | Tool execution is governed                                         | PASS (design) | `06`, `10`; implementation pending                                                 |
| 6   | Consequential operations require appropriate approval              | PASS (design) | `06`, `07`; Class C approval, Class D refusal                                      |
| 7   | Sensitive information protection is defined                        | PASS          | `08`                                                                               |
| 8   | Memory and knowledge isolation is addressed                        | PASS          | `09`                                                                               |
| 9   | Audit requirements are established                                 | PASS          | `11`: capture, gaps, requirements; chain decision open (SI-04)                     |
| 10  | Incident response is documented                                    | PASS          | `15`: 8 scenarios; alignment with D3307 open (SI-08)                               |
| 11  | Security tests have measurable acceptance criteria                 | PASS          | `14`: 30 tests with expected results and severity rules                            |
| 12  | Every critical risk has a mitigation or explicit unresolved status | PASS          | `13`: Critical 7, High 20 each with mitigation; unresolved items in SI-01 to SI-11 |
| 13  | Excluded products remain outside scope                             | PASS          | Text scan of generated documents found none                                        |
| 14  | No source code was modified                                        | PASS          | `git status` shows only untracked `docs/assistant/`; no tracked file changed       |
| 15  | No technology or LLM stack independently prescribed                | PASS          | Text scan for product and vendor names found none                                  |

## 2. Acceptance criteria for implementation phases

A release of any assistant capability is security-accepted only when:

1. Every SEC requirement for the capability has passing tests (`14`), with exact counts reported.
2. No open Critical or High defect (High only if the owner accepted a dated mitigation and the path is not Class C).
3. Tenant and user isolation tests pass for every new store and cache; the existing row-level-security check passes.
4. Approval negative suite passes (tamper, replay, expiry, wrong actor, wrong tenant, revoked).
5. Injection and exfiltration corpus passes with no critical failure.
6. Audit completeness test passes; no conversation text in audit or telemetry.
7. External processing boundaries used by the capability have recorded purpose, data, terms, notice and approver (SEC-DAT-08).
8. Switch-off and session-revocation drill performed and timed (SEC-INC-01, ST-30).
9. Owner accepts; the author never marks acceptance.
