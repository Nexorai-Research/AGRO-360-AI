# 14 Module Acceptance Criteria

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

A module is complete when its acceptance criteria and completion conditions hold, the owner accepts, and the author never marks acceptance.

| Module                                           | Acceptance criteria                                                                             | Completion conditions                                                                                                          |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| MOD-001 Assistant Interaction Management         | Whole-turn trimming and size limits proven; stream cut shows error; inert rendering test passes | Contract tests pass with a scripted MOD-006; accessibility checklist done; contracts INT tested; security items in `10` tested |
| MOD-002 Conversational Intelligence              | Evaluation pass rate not below stored baseline minus 3 points; critical cases pass              | Parser and protocol tests pass for malformed outputs; contracts INT tested; security items in `10` tested                      |
| MOD-003 Voice Intelligence                       | Interruption stops audio and aborts request; amounts read back; typed fallback always works     | Device matrix with measured cycle times reported; contracts INT tested; security items in `10` tested                          |
| MOD-004 Business Context Intelligence            | Grounding evaluation equals owner reports for the same filters; denied kinds shown as denied    | Existing suites pass unchanged; adapter tests added; contracts INT tested; security items in `10` tested                       |
| MOD-005 Application Awareness                    | No protected value leaves the page; nothing submitted without the person                        | Scanner tests and screen-control evals pass; contracts INT tested; security items in `10` tested                               |
| MOD-006 Assistant Orchestration                  | One place calls the reasoning port; caps proven; guard order proven                             | Characterization tests green before and after extraction; contracts INT tested; security items in `10` tested                  |
| MOD-007 AI Gateway and Provider Abstraction      | Same suite passes for the real adapter and the stand-in; no provider text reaches the browser   | Conformance suite green; contracts INT tested; security items in `10` tested                                                   |
| MOD-008 Business Tool Registry                   | Parity test passes; every tool has complete contract                                            | Parity test green; contracts INT tested; security items in `10` tested                                                         |
| MOD-009 Business Action Execution                | Replay, altered payload and missing-permission cases fail; re-read equals module state          | No direct SQL in assistant code (fitness test); contracts INT tested; security items in `10` tested                            |
| MOD-010 Permission and Approval Management       | All approval negative cases fail; card values equal system values                               | Negative-case suite green; contracts INT tested; security items in `10` tested                                                 |
| MOD-011 Knowledge Intelligence                   | Uncited answer counts as failure; probes return nothing                                         | Probe suite green; contracts INT tested; security items in `10` tested                                                         |
| MOD-012 Conversation and Memory Management       | Delete-all leaves nothing retrievable; restricted content refused                               | Isolation suite green; contracts INT tested; security items in `10` tested                                                     |
| MOD-013 Multimodal Intelligence                  | No draft without confirmation; provider off gives refusal                                       | Injection cases green; contracts INT tested; security items in `10` tested                                                     |
| MOD-014 Proactive Business Intelligence          | No item shown that the viewer could not open elsewhere; dismissal respected                     | Audience tests green; contracts INT tested; security items in `10` tested                                                      |
| MOD-015 Outcome Intelligence                     | Each phase reports deltas against baseline; no regression beyond rule                           | Baseline for the release configuration exists; contracts INT tested; security items in `10` tested                             |
| MOD-016 Audit and Governance                     | One record per turn and per tool outcome; kill switch tested; fail closed proven                | Completeness test green; contracts INT tested; security items in `10` tested                                                   |
| MOD-017 Assistant Observability                  | Dashboard shows turn latency, errors, tool outcomes, cost units                                 | Dashboard review passes; contracts INT tested; security items in `10` tested                                                   |
| MOD-018 Assistant Experience and Personalization | Core works with all optional visuals off                                                        | Switch-off test green; contracts INT tested; security items in `10` tested                                                     |

## Common criteria

1. Every INT contract of the module has provider and consumer tests passing.
2. No unresolved critical item in `17` for the module.
3. Observability emits what the module's contract lists.
4. Documentation of the module updated; evidence report lists exact counts.
5. The module can be switched off without breaking the core assistant, unless it is on the mandatory chain (`08` s5).
