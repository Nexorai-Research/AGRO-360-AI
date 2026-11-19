# 03 Module Responsibility Matrix

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

Every responsibility has exactly one owner. 111 responsibilities listed; conflicting duplicates found: **0**. Boundaries that touch (handled by explicit contracts, not shared ownership) are listed after the table.

| Responsibility                                                                                       | Owner                                            | Consumers                                   |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------- |
| Interaction lifecycle                                                                                | MOD-001 Assistant Interaction Management         | -                                           |
| Session                                                                                              | MOD-001 Assistant Interaction Management         | -                                           |
| Input normalisation                                                                                  | MOD-001 Assistant Interaction Management         | -                                           |
| Response delivery and interruption                                                                   | MOD-001 Assistant Interaction Management         | -                                           |
| Hosting of the conversation panel                                                                    | MOD-001 Assistant Interaction Management         | -                                           |
| Intent classes                                                                                       | MOD-002 Conversational Intelligence              | MOD-006                                     |
| Entity extraction                                                                                    | MOD-002 Conversational Intelligence              | MOD-006                                     |
| Follow-up and ambiguity handling                                                                     | MOD-002 Conversational Intelligence              | MOD-006                                     |
| Language handling                                                                                    | MOD-002 Conversational Intelligence              | MOD-006                                     |
| Offline rule-based mode                                                                              | MOD-002 Conversational Intelligence              | MOD-006                                     |
| Speech input                                                                                         | MOD-003 Voice Intelligence                       | MOD-001                                     |
| Transcript with confidence                                                                           | MOD-003 Voice Intelligence                       | MOD-001                                     |
| Spoken replies                                                                                       | MOD-003 Voice Intelligence                       | MOD-001                                     |
| Interruption                                                                                         | MOD-003 Voice Intelligence                       | MOD-001                                     |
| Audio state                                                                                          | MOD-003 Voice Intelligence                       | MOD-001                                     |
| Permission notice                                                                                    | MOD-003 Voice Intelligence                       | MOD-001                                     |
| Text fallback                                                                                        | MOD-003 Voice Intelligence                       | MOD-001                                     |
| Tenant                                                                                               | MOD-004 Business Context Intelligence            | MOD-006, MOD-014                            |
| User                                                                                                 | MOD-004 Business Context Intelligence            | MOD-006, MOD-014                            |
| Branch                                                                                               | MOD-004 Business Context Intelligence            | MOD-006, MOD-014                            |
| Role context; business facts with provenance; current business period; context validation and expiry | MOD-004 Business Context Intelligence            | MOD-006, MOD-014                            |
| Current page                                                                                         | MOD-005 Application Awareness                    | MOD-001                                     |
| Active module                                                                                        | MOD-005 Application Awareness                    | MOD-001                                     |
| Selected entity                                                                                      | MOD-005 Application Awareness                    | MOD-001                                     |
| Active workflow awareness                                                                            | MOD-005 Application Awareness                    | MOD-001                                     |
| Screen snapshot                                                                                      | MOD-005 Application Awareness                    | MOD-001                                     |
| Field targeting                                                                                      | MOD-005 Application Awareness                    | MOD-001                                     |
| Navigation help                                                                                      | MOD-005 Application Awareness                    | MOD-001                                     |
| Authorized state access                                                                              | MOD-005 Application Awareness                    | MOD-001                                     |
| Gateway edge                                                                                         | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Request coordination                                                                                 | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Intent routing                                                                                       | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Task planning                                                                                        | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Capability selection                                                                                 | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Multi-step coordination                                                                              | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Tool-call caps                                                                                       | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Timeouts                                                                                             | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Response composition                                                                                 | MOD-006 Assistant Orchestration                  | MOD-001                                     |
| Request lifecycle                                                                                    | MOD-007 AI Gateway and Provider Abstraction      | MOD-002, MOD-013                            |
| Provider abstraction                                                                                 | MOD-007 AI Gateway and Provider Abstraction      | MOD-002, MOD-013                            |
| Response normalisation                                                                               | MOD-007 AI Gateway and Provider Abstraction      | MOD-002, MOD-013                            |
| Usage tracking                                                                                       | MOD-007 AI Gateway and Provider Abstraction      | MOD-002, MOD-013                            |
| Failure handling                                                                                     | MOD-007 AI Gateway and Provider Abstraction      | MOD-002, MOD-013                            |
| Stand-in for tests                                                                                   | MOD-007 AI Gateway and Provider Abstraction      | MOD-002, MOD-013                            |
| Definitions                                                                                          | MOD-008 Business Tool Registry                   | MOD-006, MOD-009, MOD-010                   |
| Metadata                                                                                             | MOD-008 Business Tool Registry                   | MOD-006, MOD-009, MOD-010                   |
| Input and output contracts                                                                           | MOD-008 Business Tool Registry                   | MOD-006, MOD-009, MOD-010                   |
| Discovery                                                                                            | MOD-008 Business Tool Registry                   | MOD-006, MOD-009, MOD-010                   |
| Lifecycle                                                                                            | MOD-008 Business Tool Registry                   | MOD-006, MOD-009, MOD-010                   |
| Versioning                                                                                           | MOD-008 Business Tool Registry                   | MOD-006, MOD-009, MOD-010                   |
| Executor attribute                                                                                   | MOD-008 Business Tool Registry                   | MOD-006, MOD-009, MOD-010                   |
| Read tool execution                                                                                  | MOD-009 Business Action Execution                | MOD-006, MOD-013                            |
| Draft creation                                                                                       | MOD-009 Business Action Execution                | MOD-006, MOD-013                            |
| Approved execution                                                                                   | MOD-009 Business Action Execution                | MOD-006, MOD-013                            |
| Validation                                                                                           | MOD-009 Business Action Execution                | MOD-006, MOD-013                            |
| Idempotency                                                                                          | MOD-009 Business Action Execution                | MOD-006, MOD-013                            |
| Status                                                                                               | MOD-009 Business Action Execution                | MOD-006, MOD-013                            |
| Result re-read                                                                                       | MOD-009 Business Action Execution                | MOD-006, MOD-013                            |
| Permission validation                                                                                | MOD-010 Permission and Approval Management       | MOD-006, MOD-009                            |
| Risk classification                                                                                  | MOD-010 Permission and Approval Management       | MOD-006, MOD-009                            |
| User confirmation                                                                                    | MOD-010 Permission and Approval Management       | MOD-006, MOD-009                            |
| Human approval                                                                                       | MOD-010 Permission and Approval Management       | MOD-006, MOD-009                            |
| Approval lifecycle                                                                                   | MOD-010 Permission and Approval Management       | MOD-006, MOD-009                            |
| Execution restrictions                                                                               | MOD-010 Permission and Approval Management       | MOD-006, MOD-009                            |
| Confirmation card                                                                                    | MOD-010 Permission and Approval Management       | MOD-006, MOD-009                            |
| Business knowledge retrieval                                                                         | MOD-011 Knowledge Intelligence                   | MOD-006                                     |
| Documentation retrieval                                                                              | MOD-011 Knowledge Intelligence                   | MOD-006                                     |
| Source attribution                                                                                   | MOD-011 Knowledge Intelligence                   | MOD-006                                     |
| Freshness                                                                                            | MOD-011 Knowledge Intelligence                   | MOD-006                                     |
| Retrieval authorization                                                                              | MOD-011 Knowledge Intelligence                   | MOD-006                                     |
| Conversation history                                                                                 | MOD-012 Conversation and Memory Management       | MOD-001, MOD-006                            |
| Preferences                                                                                          | MOD-012 Conversation and Memory Management       | MOD-001, MOD-006                            |
| Persistent memory                                                                                    | MOD-012 Conversation and Memory Management       | MOD-001, MOD-006                            |
| Retention                                                                                            | MOD-012 Conversation and Memory Management       | MOD-001, MOD-006                            |
| Correction                                                                                           | MOD-012 Conversation and Memory Management       | MOD-001, MOD-006                            |
| Deletion                                                                                             | MOD-012 Conversation and Memory Management       | MOD-001, MOD-006                            |
| History and memory surfaces                                                                          | MOD-012 Conversation and Memory Management       | MOD-001, MOD-006                            |
| Image and document input                                                                             | MOD-013 Multimodal Intelligence                  | MOD-006                                     |
| Invoice extraction                                                                                   | MOD-013 Multimodal Intelligence                  | MOD-006                                     |
| Visual interpretation                                                                                | MOD-013 Multimodal Intelligence                  | MOD-006                                     |
| Validation of extracted data                                                                         | MOD-013 Multimodal Intelligence                  | MOD-006                                     |
| Event evaluation                                                                                     | MOD-014 Proactive Business Intelligence          | MOD-001                                     |
| Alerts                                                                                               | MOD-014 Proactive Business Intelligence          | MOD-001                                     |
| Anomaly identification                                                                               | MOD-014 Proactive Business Intelligence          | MOD-001                                     |
| Recommendations                                                                                      | MOD-014 Proactive Business Intelligence          | MOD-001                                     |
| Notification coordination                                                                            | MOD-014 Proactive Business Intelligence          | MOD-001                                     |
| Dedupe                                                                                               | MOD-014 Proactive Business Intelligence          | MOD-001                                     |
| Snooze                                                                                               | MOD-014 Proactive Business Intelligence          | MOD-001                                     |
| Execution result verification records                                                                | MOD-015 Outcome Intelligence                     | MOD-009, MOD-014                            |
| Business outcome tracking                                                                            | MOD-015 Outcome Intelligence                     | MOD-009, MOD-014                            |
| Feedback                                                                                             | MOD-015 Outcome Intelligence                     | MOD-009, MOD-014                            |
| Failure reports                                                                                      | MOD-015 Outcome Intelligence                     | MOD-009, MOD-014                            |
| Outcome history                                                                                      | MOD-015 Outcome Intelligence                     | MOD-009, MOD-014                            |
| Quality evaluation                                                                                   | MOD-015 Outcome Intelligence                     | MOD-009, MOD-014                            |
| Interaction and tool auditing                                                                        | MOD-016 Audit and Governance                     | MOD-006, MOD-009, MOD-010, MOD-012, MOD-015 |
| Approval records                                                                                     | MOD-016 Audit and Governance                     | MOD-006, MOD-009, MOD-010, MOD-012, MOD-015 |
| Security events                                                                                      | MOD-016 Audit and Governance                     | MOD-006, MOD-009, MOD-010, MOD-012, MOD-015 |
| Governance controls (switches                                                                        | MOD-016 Audit and Governance                     | MOD-006, MOD-009, MOD-010, MOD-012, MOD-015 |
| Quota                                                                                                | MOD-016 Audit and Governance                     | MOD-006, MOD-009, MOD-010, MOD-012, MOD-015 |
| Request limits)                                                                                      | MOD-016 Audit and Governance                     | MOD-006, MOD-009, MOD-010, MOD-012, MOD-015 |
| Compliance and data retention policy                                                                 | MOD-016 Audit and Governance                     | MOD-006, MOD-009, MOD-010, MOD-012, MOD-015 |
| Request tracing                                                                                      | MOD-017 Assistant Observability                  | MOD-007                                     |
| Execution monitoring                                                                                 | MOD-017 Assistant Observability                  | MOD-007                                     |
| Failure and latency metrics                                                                          | MOD-017 Assistant Observability                  | MOD-007                                     |
| Usage monitoring                                                                                     | MOD-017 Assistant Observability                  | MOD-007                                     |
| Operational health                                                                                   | MOD-017 Assistant Observability                  | MOD-007                                     |
| Appearance                                                                                           | MOD-018 Assistant Experience and Personalization | MOD-001, MOD-003                            |
| Interaction                                                                                          | MOD-018 Assistant Experience and Personalization | MOD-001, MOD-003                            |
| Voice                                                                                                | MOD-018 Assistant Experience and Personalization | MOD-001, MOD-003                            |
| Language and accessibility preferences                                                               | MOD-018 Assistant Experience and Personalization | MOD-001, MOD-003                            |
| Optional 3D and camera overlay                                                                       | MOD-018 Assistant Experience and Personalization | MOD-001, MOD-003                            |

## Touching boundaries (single owner each)

| Topic                            | Owner            | Other module's role                               |
| -------------------------------- | ---------------- | ------------------------------------------------- |
| Confirmation of an action        | MOD-010          | MOD-001 hosts the panel; MOD-003 never confirms   |
| Deletion of memory               | MOD-012 executes | MOD-016 sets retention policy and receives events |
| Reasoning call                   | MOD-007          | MOD-002 and MOD-013 use it                        |
| Reads of business data for tools | MOD-009          | MOD-004 reads context through the context service |
| Audit of an approval             | MOD-016 stores   | MOD-010 emits                                     |
| Evaluation of answers            | MOD-015          | MOD-002 is the subject                            |
