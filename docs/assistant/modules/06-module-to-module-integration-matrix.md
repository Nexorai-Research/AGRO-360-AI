# 06 Module-to-Module Integration Matrix

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

30 contracts. Direction: the source depends on the destination (calls it). Return paths of a call (for example the answer stream of INT-01) are part of the same contract and are not separate dependencies. `Optional` means the source works without the destination (degraded).

## INT-01 MOD-001 to MOD-006

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-001 Assistant Interaction Management to MOD-006 Assistant Orchestration              |
| Business purpose       | Submit a turn and receive the answer stream                                              |
| Trigger                | Person sends text or transcript                                                          |
| Request structure      | normalised turn, session ref                                                             |
| Response structure     | event stream then final answer                                                           |
| Validation             | size, roles, language, date                                                              |
| Authorization          | Verified session                                                                         |
| Error contract         | VALIDATION, RATE_LIMITED, UNAVAILABLE, GUARDED                                           |
| Timeout behaviour      | Per request, stream abortable                                                            |
| Retry policy           | None automatic; person retries                                                           |
| Idempotency            | Not required (no state change); proposals carry own keys                                 |
| Audit                  | Turn recorded by MOD-006                                                                 |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-02 MOD-001 to MOD-003

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-001 Assistant Interaction Management to MOD-003 Voice Intelligence                   |
| Business purpose       | Listen and speak through the voice port                                                  |
| Trigger                | Mic tap, reply ready                                                                     |
| Request structure      | language, text                                                                           |
| Response structure     | transcript, audio state                                                                  |
| Validation             | language supported                                                                       |
| Authorization          | Consent state                                                                            |
| Error contract         | DENIED, UNSUPPORTED                                                                      |
| Timeout behaviour      | Capture limit                                                                            |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No audio logged                                                                          |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-03 MOD-001 to MOD-005

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-001 Assistant Interaction Management to MOD-005 Application Awareness                |
| Business purpose       | Collect screen hints                                                                     |
| Trigger                | Before each turn                                                                         |
| Request structure      | none                                                                                     |
| Response structure     | snapshot (data)                                                                          |
| Validation             | protected fields excluded                                                                |
| Authorization          | Visible to the person                                                                    |
| Error contract         | NONE                                                                                     |
| Timeout behaviour      | Local                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-04 MOD-001 to MOD-012 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-001 Assistant Interaction Management to MOD-012 Conversation and Memory Management   |
| Business purpose       | Persist or read turns when history is enabled                                            |
| Trigger                | Turn finished or history opened                                                          |
| Request structure      | turn, consent                                                                            |
| Response structure     | stored ref or items                                                                      |
| Validation             | consent present                                                                          |
| Authorization          | Own items only                                                                           |
| Error contract         | UNAVAILABLE, DENIED                                                                      |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Retry once for reads                                                                     |
| Idempotency            | Key per turn for writes                                                                  |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-05 MOD-001 to MOD-014 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-001 Assistant Interaction Management to MOD-014 Proactive Business Intelligence      |
| Business purpose       | Pull notices to show in the assistant                                                    |
| Trigger                | Panel open or periodic                                                                   |
| Request structure      | viewer                                                                                   |
| Response structure     | notices                                                                                  |
| Validation             | scope                                                                                    |
| Authorization          | Permission and scope                                                                     |
| Error contract         | NONE                                                                                     |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Retry later                                                                              |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-06 MOD-001 to MOD-018

| Item                   | Content                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------- |
| Source and destination | MOD-001 Assistant Interaction Management to MOD-018 Assistant Experience and Personalization |
| Business purpose       | Read presentation preferences                                                                |
| Trigger                | Start                                                                                        |
| Request structure      | person                                                                                       |
| Response structure     | preferences                                                                                  |
| Validation             | known keys                                                                                   |
| Authorization          | Own                                                                                          |
| Error contract         | NONE                                                                                         |
| Timeout behaviour      | Local                                                                                        |
| Retry policy           | None                                                                                         |
| Idempotency            | n/a                                                                                          |
| Audit                  | No                                                                                           |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`)     |

## INT-07 MOD-003 to MOD-018

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-003 Voice Intelligence to MOD-018 Assistant Experience and Personalization           |
| Business purpose       | Read voice preferences                                                                   |
| Trigger                | Start                                                                                    |
| Request structure      | person                                                                                   |
| Response structure     | voice settings                                                                           |
| Validation             | known keys                                                                               |
| Authorization          | Own                                                                                      |
| Error contract         | NONE                                                                                     |
| Timeout behaviour      | Local                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-08 MOD-006 to MOD-016

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-016 Audit and Governance                          |
| Business purpose       | Guard check and audit of the turn                                                        |
| Trigger                | Start and end of turn                                                                    |
| Request structure      | tenant, tool, outcome                                                                    |
| Response structure     | allow or refuse; ack                                                                     |
| Validation             | known tool                                                                               |
| Authorization          | Platform                                                                                 |
| Error contract         | SWITCH_OFF, QUOTA, LIMIT, UNAVAILABLE (fail closed)                                      |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | None for guard; audit write retried once then blocks writes                              |
| Idempotency            | n/a                                                                                      |
| Audit                  | This is the audit                                                                        |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-09 MOD-006 to MOD-004

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-004 Business Context Intelligence                 |
| Business purpose       | Resolve business context                                                                 |
| Trigger                | Turn needs facts                                                                         |
| Request structure      | topic, hints                                                                             |
| Response structure     | context bundle                                                                           |
| Validation             | hints validated                                                                          |
| Authorization          | Kinds the person may read                                                                |
| Error contract         | DENIED, MISSING, STALE, ERROR per element                                                |
| Timeout behaviour      | Bounded                                                                                  |
| Retry policy           | Retry once idempotent read                                                               |
| Idempotency            | n/a                                                                                      |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-10 MOD-006 to MOD-012 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-012 Conversation and Memory Management            |
| Business purpose       | Read session and memory for the turn                                                     |
| Trigger                | Turn start                                                                               |
| Request structure      | scope                                                                                    |
| Response structure     | items                                                                                    |
| Validation             | consent                                                                                  |
| Authorization          | Own items                                                                                |
| Error contract         | UNAVAILABLE (continue without)                                                           |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-11 MOD-006 to MOD-011 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-011 Knowledge Intelligence                        |
| Business purpose       | Retrieve approved passages                                                               |
| Trigger                | Question needs knowledge                                                                 |
| Request structure      | question, language                                                                       |
| Response structure     | passages with citations                                                                  |
| Validation             | approved only                                                                            |
| Authorization          | Person's access                                                                          |
| Error contract         | NONE_FOUND, UNAVAILABLE                                                                  |
| Timeout behaviour      | Bounded                                                                                  |
| Retry policy           | Retry once                                                                               |
| Idempotency            | n/a                                                                                      |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-12 MOD-006 to MOD-002

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-002 Conversational Intelligence                   |
| Business purpose       | Understand and phrase                                                                    |
| Trigger                | Each reasoning step                                                                      |
| Request structure      | turn, context, memory, passages                                                          |
| Response structure     | text and tool requests                                                                   |
| Validation             | protocol shape                                                                           |
| Authorization          | n/a                                                                                      |
| Error contract         | MODEL_UNAVAILABLE, MALFORMED                                                             |
| Timeout behaviour      | Per step                                                                                 |
| Retry policy           | As MOD-007                                                                               |
| Idempotency            | n/a                                                                                      |
| Audit                  | Prompt version                                                                           |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-13 MOD-006 to MOD-008

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-008 Business Tool Registry                        |
| Business purpose       | Look up tools for the turn                                                               |
| Trigger                | Planning                                                                                 |
| Request structure      | caller role                                                                              |
| Response structure     | tool list and metadata                                                                   |
| Validation             | n/a                                                                                      |
| Authorization          | Role filter                                                                              |
| Error contract         | UNKNOWN_TOOL                                                                             |
| Timeout behaviour      | Local                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-14 MOD-006 to MOD-010

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-010 Permission and Approval Management            |
| Business purpose       | Authorize and propose                                                                    |
| Trigger                | Tool request returned by model                                                           |
| Request structure      | tool request, session                                                                    |
| Response structure     | decision, display rows, approval                                                         |
| Validation             | schema, permissions, scope                                                               |
| Authorization          | Defines authorization                                                                    |
| Error contract         | DENIED, PROHIBITED                                                                       |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | Proposal key                                                                             |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-15 MOD-006 to MOD-009

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-009 Business Action Execution                     |
| Business purpose       | Execute a read or an approved action                                                     |
| Trigger                | After decision                                                                           |
| Request structure      | tool, args, approval                                                                     |
| Response structure     | result and verification                                                                  |
| Validation             | contract                                                                                 |
| Authorization          | Person's authority                                                                       |
| Error contract         | REJECTED, TIMEOUT, PARTIAL, APPROVAL_INVALID                                             |
| Timeout behaviour      | Per tool                                                                                 |
| Retry policy           | Reads once; writes never                                                                 |
| Idempotency            | Required for writes                                                                      |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-16 MOD-006 to MOD-013 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-006 Assistant Orchestration to MOD-013 Multimodal Intelligence                       |
| Business purpose       | Route an attachment                                                                      |
| Trigger                | Attachment present                                                                       |
| Request structure      | attachment, purpose                                                                      |
| Response structure     | structured suggestion                                                                    |
| Validation             | limits                                                                                   |
| Authorization          | Review permission                                                                        |
| Error contract         | UNSUPPORTED, PROVIDER_OFF                                                                |
| Timeout behaviour      | Per analysis                                                                             |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-17 MOD-002 to MOD-007

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-002 Conversational Intelligence to MOD-007 AI Gateway and Provider Abstraction       |
| Business purpose       | Call the reasoning capability                                                            |
| Trigger                | Understand step                                                                          |
| Request structure      | instructions, messages, tools                                                            |
| Response structure     | blocks, usage                                                                            |
| Validation             | bounded size                                                                             |
| Authorization          | Server credentials                                                                       |
| Error contract         | UNAVAILABLE, MALFORMED, LIMITED, TIMEOUT                                                 |
| Timeout behaviour      | 60 s whole, 90 s stream (existing)                                                       |
| Retry policy           | Idempotent failures only, never after a tool request was streamed                        |
| Idempotency            | n/a                                                                                      |
| Audit                  | Usage to MOD-017                                                                         |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-18 MOD-013 to MOD-007 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-013 Multimodal Intelligence to MOD-007 AI Gateway and Provider Abstraction           |
| Business purpose       | Vision capability                                                                        |
| Trigger                | Analysis step                                                                            |
| Request structure      | image reference, instructions                                                            |
| Response structure     | text                                                                                     |
| Validation             | limits                                                                                   |
| Authorization          | Server credentials                                                                       |
| Error contract         | PROVIDER_OFF, UNAVAILABLE                                                                |
| Timeout behaviour      | Per call                                                                                 |
| Retry policy           | Once                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | Usage to MOD-017                                                                         |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-19 MOD-013 to MOD-009

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-013 Multimodal Intelligence to MOD-009 Business Action Execution                     |
| Business purpose       | Create a draft after confirmation                                                        |
| Trigger                | Person confirms                                                                          |
| Request structure      | draft payload, approval                                                                  |
| Response structure     | draft ref                                                                                |
| Validation             | module rules                                                                             |
| Authorization          | Person's authority                                                                       |
| Error contract         | REJECTED                                                                                 |
| Timeout behaviour      | Per tool                                                                                 |
| Retry policy           | None                                                                                     |
| Idempotency            | Required                                                                                 |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-20 MOD-009 to MOD-008

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-009 Business Action Execution to MOD-008 Business Tool Registry                      |
| Business purpose       | Tool contract for validation                                                             |
| Trigger                | Before execution                                                                         |
| Request structure      | name, version                                                                            |
| Response structure     | contract                                                                                 |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | UNKNOWN_TOOL, DEPRECATED                                                                 |
| Timeout behaviour      | Local                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-21 MOD-009 to MOD-010

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-009 Business Action Execution to MOD-010 Permission and Approval Management          |
| Business purpose       | Verify approval before executing                                                         |
| Trigger                | Execute step                                                                             |
| Request structure      | token, payload                                                                           |
| Response structure     | valid or not                                                                             |
| Validation             | binding fields match                                                                     |
| Authorization          | n/a                                                                                      |
| Error contract         | INVALID                                                                                  |
| Timeout behaviour      | Local                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | Single use                                                                               |
| Audit                  | Via MOD-016                                                                              |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-22 MOD-009 to MOD-015

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-009 Business Action Execution to MOD-015 Outcome Intelligence                        |
| Business purpose       | Record verification and outcome                                                          |
| Trigger                | After execution                                                                          |
| Request structure      | action ref, result                                                                       |
| Response structure     | ack                                                                                      |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | INVALID (non-blocking)                                                                   |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Once                                                                                     |
| Idempotency            | Key per execution                                                                        |
| Audit                  | Self                                                                                     |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-23 MOD-009 to MOD-016

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-009 Business Action Execution to MOD-016 Audit and Governance                        |
| Business purpose       | Audit execution                                                                          |
| Trigger                | Each tool outcome                                                                        |
| Request structure      | tool, version, outcome, hashes                                                           |
| Response structure     | ack                                                                                      |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | WRITE_FAILED                                                                             |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Once then block writes                                                                   |
| Idempotency            | Key per execution                                                                        |
| Audit                  | This is the audit                                                                        |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-24 MOD-010 to MOD-008

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-010 Permission and Approval Management to MOD-008 Business Tool Registry             |
| Business purpose       | Read risk metadata of a tool                                                             |
| Trigger                | Authorize                                                                                |
| Request structure      | name                                                                                     |
| Response structure     | tier, permissions, approval policy                                                       |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | UNKNOWN_TOOL                                                                             |
| Timeout behaviour      | Local                                                                                    |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-25 MOD-010 to MOD-016

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-010 Permission and Approval Management to MOD-016 Audit and Governance               |
| Business purpose       | Read policy and record approvals                                                         |
| Trigger                | Authorize and issue                                                                      |
| Request structure      | action, policy key                                                                       |
| Response structure     | policy; ack                                                                              |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | UNAVAILABLE (fail closed)                                                                |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Once                                                                                     |
| Idempotency            | Key per approval                                                                         |
| Audit                  | This is the audit                                                                        |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-26 MOD-012 to MOD-016

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-012 Conversation and Memory Management to MOD-016 Audit and Governance               |
| Business purpose       | Read retention policy; emit deletion and write events                                    |
| Trigger                | Write, expiry, deletion                                                                  |
| Request structure      | data class                                                                               |
| Response structure     | policy; ack                                                                              |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | UNAVAILABLE                                                                              |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Retry                                                                                    |
| Idempotency            | Key per event                                                                            |
| Audit                  | Self                                                                                     |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-27 MOD-014 to MOD-004

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-014 Proactive Business Intelligence to MOD-004 Business Context Intelligence         |
| Business purpose       | Read facts to evaluate triggers                                                          |
| Trigger                | Scheduled pass                                                                           |
| Request structure      | stored scope, kinds                                                                      |
| Response structure     | context elements                                                                         |
| Validation             | scope valid                                                                              |
| Authorization          | Stored scope revalidated                                                                 |
| Error contract         | DENIED, ERROR                                                                            |
| Timeout behaviour      | Per pass                                                                                 |
| Retry policy           | Next pass                                                                                |
| Idempotency            | Idempotent passes                                                                        |
| Audit                  | Job record                                                                               |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-28 MOD-014 to MOD-015 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-014 Proactive Business Intelligence to MOD-015 Outcome Intelligence                  |
| Business purpose       | Read outcomes to avoid repeating dismissed advice                                        |
| Trigger                | Evaluation                                                                               |
| Request structure      | item key                                                                                 |
| Response structure     | history                                                                                  |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | NONE                                                                                     |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Next pass                                                                                |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-29 MOD-015 to MOD-016 (optional)

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-015 Outcome Intelligence to MOD-016 Audit and Governance                             |
| Business purpose       | Emit quality and outcome records for audit                                               |
| Trigger                | Record                                                                                   |
| Request structure      | record                                                                                   |
| Response structure     | ack                                                                                      |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | WRITE_FAILED (non-blocking)                                                              |
| Timeout behaviour      | Short                                                                                    |
| Retry policy           | Once                                                                                     |
| Idempotency            | Key per record                                                                           |
| Audit                  | Self                                                                                     |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |

## INT-30 MOD-007 to MOD-017

| Item                   | Content                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Source and destination | MOD-007 AI Gateway and Provider Abstraction to MOD-017 Assistant Observability           |
| Business purpose       | Report usage and latency                                                                 |
| Trigger                | Each call                                                                                |
| Request structure      | metrics                                                                                  |
| Response structure     | ack                                                                                      |
| Validation             | n/a                                                                                      |
| Authorization          | n/a                                                                                      |
| Error contract         | DROPPED                                                                                  |
| Timeout behaviour      | Fire and forget                                                                          |
| Retry policy           | None                                                                                     |
| Idempotency            | n/a                                                                                      |
| Audit                  | No                                                                                       |
| Version compatibility  | v1; additive optional fields only; breaking change needs new version and approval (`15`) |
