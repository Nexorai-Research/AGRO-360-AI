# 05 Module Interface Contracts

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

Operations each module provides. Data shapes are logical (fields and meaning), not a transport or language. Errors are stable codes; no internal text is exposed. Compatibility: see `15`.

## MOD-001 Assistant Interaction Management

| Operation | Name       | Input           | Output                                  | Error codes                           | Authorization                                                     |
| --------- | ---------- | --------------- | --------------------------------------- | ------------------------------------- | ----------------------------------------------------------------- |
| OP-001-1  | submitTurn | normalised turn | event stream: text pieces, final answer | VALIDATION, RATE_LIMITED, UNAVAILABLE | Session of a signed-in person; features offered only if permitted |
| OP-001-2  | interrupt  | turn id         | ack                                     | none                                  | Session of a signed-in person; features offered only if permitted |

## MOD-002 Conversational Intelligence

| Operation | Name             | Input                           | Output                 | Error codes                  | Authorization                                  |
| --------- | ---------------- | ------------------------------- | ---------------------- | ---------------------------- | ---------------------------------------------- |
| OP-002-1  | understand       | turn, context, memory, passages | text and tool requests | MODEL_UNAVAILABLE, MALFORMED | None own; tool requests are checked by MOD-010 |
| OP-002-2  | offlineInterpret | text                            | UI action or none      | NOT_UNDERSTOOD               | None own; tool requests are checked by MOD-010 |

## MOD-003 Voice Intelligence

| Operation | Name   | Input          | Output                 | Error codes                    | Authorization                                                       |
| --------- | ------ | -------------- | ---------------------- | ------------------------------ | ------------------------------------------------------------------- |
| OP-003-1  | listen | language       | transcript, confidence | DENIED, UNSUPPORTED, NO_SPEECH | Notice and consent before first use; no write is confirmed by voice |
| OP-003-2  | speak  | text, language | ack, audio state       | UNSUPPORTED                    | Notice and consent before first use; no write is confirmed by voice |
| OP-003-3  | stop   | none           | ack                    | none                           | Notice and consent before first use; no write is confirmed by voice |

## MOD-004 Business Context Intelligence

| Operation | Name           | Input        | Output                        | Error codes                               | Authorization                                                       |
| --------- | -------------- | ------------ | ----------------------------- | ----------------------------------------- | ------------------------------------------------------------------- |
| OP-004-1  | resolveContext | topic, hints | context bundle                | DENIED, MISSING, STALE, ERROR per element | Elements only for kinds the person may read; personal data withheld |
| OP-004-2  | validateHint   | hint         | validated entity or not found | NOT_FOUND                                 | Elements only for kinds the person may read; personal data withheld |

## MOD-005 Application Awareness

| Operation | Name        | Input             | Output      | Error codes                | Authorization                              |
| --------- | ----------- | ----------------- | ----------- | -------------------------- | ------------------------------------------ |
| OP-005-1  | scanScreen  | none              | snapshot    | NONE                       | Only screens and fields the person can see |
| OP-005-2  | actOnScreen | target id, action | result text | PROTECTED_FIELD, NOT_FOUND | Only screens and fields the person can see |

## MOD-006 Assistant Orchestration

| Operation | Name       | Input                       | Output        | Error codes                      | Authorization                                |
| --------- | ---------- | --------------------------- | ------------- | -------------------------------- | -------------------------------------------- |
| OP-006-1  | runTurn    | normalised request, session | answer events | GUARDED, UNAVAILABLE, VALIDATION | Verified session; guards first; fails closed |
| OP-006-2  | cancelTurn | turn id                     | ack           | NOT_FOUND                        | Verified session; guards first; fails closed |

## MOD-007 AI Gateway and Provider Abstraction

| Operation | Name     | Input   | Output                   | Error codes                              | Authorization                |
| --------- | -------- | ------- | ------------------------ | ---------------------------------------- | ---------------------------- |
| OP-007-1  | complete | request | normalised result        | UNAVAILABLE, MALFORMED, LIMITED, TIMEOUT | Server-side credentials only |
| OP-007-2  | stream   | request | events then final result | same                                     | Server-side credentials only |

## MOD-008 Business Tool Registry

| Operation | Name       | Input          | Output                 | Error codes              | Authorization        |
| --------- | ---------- | -------------- | ---------------------- | ------------------------ | -------------------- |
| OP-008-1  | lookupTool | name, version? | metadata and contracts | UNKNOWN_TOOL, DEPRECATED | Read-only to callers |
| OP-008-2  | listTools  | caller role    | tools offered          | none                     | Read-only to callers |

## MOD-009 Business Action Execution

| Operation | Name            | Input                | Output                  | Error codes                                  | Authorization                                                         |
| --------- | --------------- | -------------------- | ----------------------- | -------------------------------------------- | --------------------------------------------------------------------- |
| OP-009-1  | executeRead     | tool, args           | result                  | DENIED, NOT_FOUND, TIMEOUT                   | The person's authority; re-checked at execution by the owner endpoint |
| OP-009-2  | executeApproved | tool, args, approval | result and verification | APPROVAL_INVALID, REJECTED, TIMEOUT, PARTIAL | The person's authority; re-checked at execution by the owner endpoint |

## MOD-010 Permission and Approval Management

| Operation | Name           | Input                 | Output                    | Error codes        | Authorization                               |
| --------- | -------------- | --------------------- | ------------------------- | ------------------ | ------------------------------------------- |
| OP-010-1  | authorize      | tool request, session | decision and display rows | DENIED, PROHIBITED | Defines authorization for assistant actions |
| OP-010-2  | issueApproval  | confirmed proposal    | approval token            | EXPIRED, TAMPERED  | Defines authorization for assistant actions |
| OP-010-3  | verifyApproval | token, payload        | valid or not              | INVALID            | Defines authorization for assistant actions |

## MOD-011 Knowledge Intelligence

| Operation | Name     | Input                     | Output                  | Error codes             | Authorization                    |
| --------- | -------- | ------------------------- | ----------------------- | ----------------------- | -------------------------------- |
| OP-011-1  | retrieve | question, language, scope | passages with citations | NONE_FOUND, UNAVAILABLE | Only sources the person may read |

## MOD-012 Conversation and Memory Management

| Operation | Name         | Input         | Output      | Error codes                | Authorization                                                                                    |
| --------- | ------------ | ------------- | ----------- | -------------------------- | ------------------------------------------------------------------------------------------------ |
| OP-012-1  | readMemory   | scope         | items       | UNAVAILABLE                | Own items only; admin cannot read another person's history without a separate audited permission |
| OP-012-2  | writeMemory  | item, consent | stored item | RESTRICTED_CONTENT, DENIED | Own items only; admin cannot read another person's history without a separate audited permission |
| OP-012-3  | deleteMemory | item or all   | ack         | FAILED                     | Own items only; admin cannot read another person's history without a separate audited permission |

## MOD-013 Multimodal Intelligence

| Operation | Name    | Input               | Output                | Error codes                           | Authorization                     |
| --------- | ------- | ------------------- | --------------------- | ------------------------------------- | --------------------------------- |
| OP-013-1  | analyse | attachment, purpose | structured suggestion | UNSUPPORTED, PROVIDER_OFF, UNREADABLE | Review permission of the analysis |

## MOD-014 Proactive Business Intelligence

| Operation | Name        | Input           | Output  | Error codes | Authorization                                                      |
| --------- | ----------- | --------------- | ------- | ----------- | ------------------------------------------------------------------ |
| OP-014-1  | listNotices | viewer scope    | notices | NONE        | Audience limited by permission and scope; stored scope revalidated |
| OP-014-2  | dismiss     | notice id, mode | ack     | NOT_FOUND   | Audience limited by permission and scope; stored scope revalidated |

## MOD-015 Outcome Intelligence

| Operation | Name           | Input              | Output | Error codes | Authorization                       |
| --------- | -------------- | ------------------ | ------ | ----------- | ----------------------------------- |
| OP-015-1  | recordOutcome  | action ref, result | ack    | INVALID     | Reports visible to governance roles |
| OP-015-2  | recordFeedback | turn ref, rating   | ack    | INVALID     | Reports visible to governance roles |

## MOD-016 Audit and Governance

| Operation | Name   | Input        | Output                      | Error codes                           | Authorization                             |
| --------- | ------ | ------------ | --------------------------- | ------------------------------------- | ----------------------------------------- |
| OP-016-1  | guard  | tenant, tool | allow or refuse with reason | SWITCH_OFF, QUOTA, LIMIT, UNAVAILABLE | Administrators with governance permission |
| OP-016-2  | audit  | event        | ack                         | WRITE_FAILED                          | Administrators with governance permission |
| OP-016-3  | policy | data class   | retention, consent rules    | NONE                                  | Administrators with governance permission |

## MOD-017 Assistant Observability

| Operation | Name | Input          | Output | Error codes | Authorization  |
| --------- | ---- | -------------- | ------ | ----------- | -------------- |
| OP-017-1  | emit | metric or span | ack    | DROPPED     | Operators only |

## MOD-018 Assistant Experience and Personalization

| Operation | Name           | Input      | Output      | Error codes | Authorization        |
| --------- | -------------- | ---------- | ----------- | ----------- | -------------------- |
| OP-018-1  | getPreferences | person     | preferences | NONE        | Own preferences only |
| OP-018-2  | setPreference  | key, value | ack         | INVALID     | Own preferences only |
