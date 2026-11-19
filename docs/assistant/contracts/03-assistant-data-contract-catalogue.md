# 03 Assistant Data Contract Catalogue

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

14 logical contracts. They define meaning and validation, not storage; no migration is implied. Versioning: `1.0 at first release; additive optional fields only inside a major version; see `16``.

## ADC-01 Assistant session

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-01                                                                                                                    |
| Purpose             | Bounded interaction period of one person on one device                                                                    |
| Ownership           | MOD-001 (client state), MOD-006 (server reference)                                                                        |
| Existing store      | None server-side today; browser memory only [V `assistant-memory.js`]                                                     |
| Required fields     | sessionId, tenantId (from token), userId (from token), startedAt, surface, language                                       |
| Optional fields     | deviceRef, expiresAt, history flag                                                                                        |
| Field semantics     | tenantId and userId are copied from the verified session, never supplied by the client; expiresAt ends pending proposals  |
| Validation rules    | sessionId opaque 16-64 chars; tenant and user not accepted from input; language in the supported list                     |
| Data classification | Internal                                                                                                                  |
| Tenant scope        | Tenant and user                                                                                                           |
| Retention           | Ends with the session; no server store unless history is on                                                               |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PROPOSED                                                                                                                  |

## ADC-02 Conversation

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-02                                                                                                                    |
| Purpose             | Ordered set of messages the person may reopen                                                                             |
| Ownership           | MOD-012                                                                                                                   |
| Existing store      | None [V absence]                                                                                                          |
| Required fields     | conversationId, tenantId, userId, createdAt, status                                                                       |
| Optional fields     | title, retainedUntil, language                                                                                            |
| Field semantics     | Exists only when history is enabled; status OPEN or CLOSED                                                                |
| Validation rules    | Owner equals session user; retainedUntil within policy                                                                    |
| Data classification | Personal                                                                                                                  |
| Tenant scope        | Tenant and user (per-user isolation)                                                                                      |
| Retention           | Off by default; 30 days if enabled (decision)                                                                             |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PROPOSED                                                                                                                  |

## ADC-03 Message

| Item                | Content                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unique ID           | ADC-03                                                                                                                                                       |
| Purpose             | One user or assistant turn, including tool blocks                                                                                                            |
| Ownership           | MOD-001 (wire), MOD-012 (stored)                                                                                                                             |
| Existing store      | Wire form exists: role, content text or blocks (text, tool_use, tool_result) [V `validateConversation`]; stored form none                                    |
| Required fields     | role (user or assistant), content, sequence                                                                                                                  |
| Optional fields     | toolCalls, sourceRefs, usage, modelVersion, promptVersion                                                                                                    |
| Field semantics     | Blocks accepted only in the verified shapes; tool_use only from the assistant; last message of a request is from the user; 1 to 40 messages, size capped [V] |
| Validation rules    | Wire validation as verified; unknown block types rejected                                                                                                    |
| Data classification | Personal                                                                                                                                                     |
| Tenant scope        | Tenant and user                                                                                                                                              |
| Retention           | As conversation                                                                                                                                              |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                                                         |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`)                                    |
| Status              | VERIFIED (wire) / PROPOSED (stored)                                                                                                                          |

## ADC-04 Interaction context

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-04                                                                                                                    |
| Purpose             | Untrusted hints plus verified facts for one turn                                                                          |
| Ownership           | MOD-005 (hints), MOD-004 (facts), MOD-006 (assembly)                                                                      |
| Existing store      | Transient; context service output exists [V `context-data.ts`]                                                            |
| Required fields     | route, language, today                                                                                                    |
| Optional fields     | selectedEntity, workflowRef, screenSnapshotRef                                                                            |
| Field semantics     | Hints marked untrusted; validated against the API before use; expire on navigation                                        |
| Validation rules    | Date `YYYY-MM-DD`; language 2-3 letters [V]; ids must be UUIDs and visible to the person                                  |
| Data classification | Internal (hints), per element (facts)                                                                                     |
| Tenant scope        | Tenant from session                                                                                                       |
| Retention           | Not stored                                                                                                                |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PARTLY VERIFIED                                                                                                           |

## ADC-05 User preferences

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-05                                                                                                                    |
| Purpose             | Presentation and voice preferences                                                                                        |
| Ownership           | MOD-018                                                                                                                   |
| Existing store      | Language and theme in the app [V `set_language`, `set_theme` tools]; assistant preferences none                           |
| Required fields     | userId, key, value                                                                                                        |
| Optional fields     | updatedAt, expiresAt                                                                                                      |
| Field semantics     | Keys from a closed list; no secrets                                                                                       |
| Validation rules    | Value length cap; closed key list                                                                                         |
| Data classification | Internal                                                                                                                  |
| Tenant scope        | Tenant and user                                                                                                           |
| Retention           | Expiring; person deletes                                                                                                  |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PARTLY VERIFIED                                                                                                           |

## ADC-06 Memory reference

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-06                                                                                                                    |
| Purpose             | Pointer to a memory item with its provenance                                                                              |
| Ownership           | MOD-012                                                                                                                   |
| Existing store      | None [V absence]                                                                                                          |
| Required fields     | memoryId, scope, kind, createdAt, expiresAt, source                                                                       |
| Optional fields     | lastUsedAt, correctedAt                                                                                                   |
| Field semantics     | source is user_said or confirmed; never inferred from untrusted text                                                      |
| Validation rules    | Restricted content refused; expiry mandatory; value cap 500 characters (proposed)                                         |
| Data classification | Personal                                                                                                                  |
| Tenant scope        | Tenant and user                                                                                                           |
| Retention           | 180 days per item (decision)                                                                                              |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PROPOSED                                                                                                                  |

## ADC-07 Tool definition

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-07                                                                                                                    |
| Purpose             | Catalogue entry for a tool                                                                                                |
| Ownership           | MOD-008                                                                                                                   |
| Existing store      | `TOOLS` (14) and `ToolRegistry`, `ACTIONS` (7) [V]                                                                        |
| Required fields     | toolName, version, class (A to D), tier, permissions, executor, inputSchema, outputClass                                  |
| Optional fields     | approvalPolicy, timeoutMs, idempotent, deprecatedAt                                                                       |
| Field semantics     | Unknown fields rejected; class D never executable; role filter                                                            |
| Validation rules    | Name unique; version integer; schema must define limits                                                                   |
| Data classification | Internal                                                                                                                  |
| Tenant scope        | Not tenant data (configuration)                                                                                           |
| Retention           | With code history                                                                                                         |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | VERIFIED (parts) / PROPOSED (unified)                                                                                     |

## ADC-08 Tool execution request

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-08                                                                                                                    |
| Purpose             | A validated request to run a tool                                                                                         |
| Ownership           | MOD-009                                                                                                                   |
| Existing store      | Chat tool arguments in the browser [V]; registry action payload in `ai.recommendation.payload` [V]                        |
| Required fields     | requestId, toolName, toolVersion, arguments, sessionId, correlationId                                                     |
| Optional fields     | approvalRef, idempotencyKey, expectedPayloadHash                                                                          |
| Field semantics     | arguments validated by the server against the contract; ids must come from the person's request or verified lookups       |
| Validation rules    | Schema check; permission and scope check; hash computed over canonical arguments [V canonicalJson]                        |
| Data classification | Per class                                                                                                                 |
| Tenant scope        | Tenant from session                                                                                                       |
| Retention           | Kept with execution record                                                                                                |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PARTLY VERIFIED                                                                                                           |

## ADC-09 Tool execution result

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-09                                                                                                                    |
| Purpose             | Outcome of a tool call and its verification                                                                               |
| Ownership           | MOD-009, MOD-015                                                                                                          |
| Existing store      | `ai.tool_invocation` (outcome, hashes, summary, duration) [V]; `ai.outcome` [V]                                           |
| Required fields     | requestId, outcome (OK, DENIED, INVALID, ERROR, TIMEOUT), startedAt, durationMs                                           |
| Optional fields     | resultRef, verification, failureClass, partialState                                                                       |
| Field semantics     | Success only when the owner module confirmed and the record was re-read; partial states stated exactly                    |
| Validation rules    | Outcome in the closed list [V CHECK]; no content in the record                                                            |
| Data classification | Audit                                                                                                                     |
| Tenant scope        | Tenant                                                                                                                    |
| Retention           | Per audit policy (open)                                                                                                   |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | VERIFIED (core) / PROPOSED (verification fields)                                                                          |

## ADC-10 Approval reference

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-10                                                                                                                    |
| Purpose             | Binding of a person's approval to an exact action                                                                         |
| Ownership           | MOD-010                                                                                                                   |
| Existing store      | `ai.approval`: nonce, recommendation id, actor, action, payload hash, tool version, policy version, approved time [V]     |
| Required fields     | approvalId, tenantId, actorId, action, targetRef, payloadHash, toolVersion, policyVersion, expiresAt                      |
| Optional fields     | secondApproverId, revokedAt, consumedAt                                                                                   |
| Field semantics     | Single use; bound to tenant and actor; any change of hash invalidates                                                     |
| Validation rules    | Hash is 64 hex [V CHECK]; expiry bounded by a maximum lifetime [V `MAX_TTL_MS`]                                           |
| Data classification | Audit                                                                                                                     |
| Tenant scope        | Tenant                                                                                                                    |
| Retention           | Per audit policy                                                                                                          |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | VERIFIED (shape) / GAP (not usable by chat, see KC-02)                                                                    |

## ADC-11 Audit reference

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-11                                                                                                                    |
| Purpose             | Pointer from any record to its audit rows                                                                                 |
| Ownership           | MOD-016                                                                                                                   |
| Existing store      | `ai.tool_invocation`, `shared.audit_event` with per-row hash [V]                                                          |
| Required fields     | auditId, tenantId, actorId, action, outcome, correlationId, at                                                            |
| Optional fields     | sessionRef, approvalRef, hash                                                                                             |
| Field semantics     | Append-only; no conversation text                                                                                         |
| Validation rules    | Correlation id from the request header or generated [V `x-correlation-id`]                                                |
| Data classification | Audit                                                                                                                     |
| Tenant scope        | Tenant                                                                                                                    |
| Retention           | Owner decision (SI-04)                                                                                                    |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | VERIFIED (core) / PROPOSED (session and approval links)                                                                   |

## ADC-12 Knowledge reference

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-12                                                                                                                    |
| Purpose             | Citation of an approved source                                                                                            |
| Ownership           | MOD-011                                                                                                                   |
| Existing store      | Agronomy knowledge workflow tables [V `ai.agro_knowledge*`]                                                               |
| Required fields     | sourceId, title, version, approvedAt                                                                                      |
| Optional fields     | expiresAt, passageRef                                                                                                     |
| Field semantics     | Only approved and unexpired sources are citable                                                                           |
| Validation rules    | Status APPROVED; expiry in the future                                                                                     |
| Data classification | Internal                                                                                                                  |
| Tenant scope        | Tenant or platform-curated read-only                                                                                      |
| Retention           | By source expiry                                                                                                          |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PARTLY VERIFIED                                                                                                           |

## ADC-13 AI usage record

| Item                | Content                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-13                                                                                                                    |
| Purpose             | Measure of assistant use for quota and cost                                                                               |
| Ownership           | MOD-016, MOD-017, MOD-007                                                                                                 |
| Existing store      | Calls counted against `ai.setting.monthly_quota` and decision log durations [V]; tokens none                              |
| Required fields     | tenantId, userId, turnId, at                                                                                              |
| Optional fields     | model version, inputUnits, outputUnits, latencyMs                                                                         |
| Field semantics     | Units are those the owner chooses (PD-13)                                                                                 |
| Validation rules    | Non-negative integers                                                                                                     |
| Data classification | Internal                                                                                                                  |
| Tenant scope        | Tenant                                                                                                                    |
| Retention           | Operational, owner decides                                                                                                |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                      |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`) |
| Status              | PARTLY VERIFIED                                                                                                           |

## ADC-14 Proactive notification

| Item                | Content                                                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Unique ID           | ADC-14                                                                                                                            |
| Purpose             | A notice shown to permitted people                                                                                                |
| Ownership           | MOD-014                                                                                                                           |
| Existing store      | `ai.notification` with kind, severity, title (3-200), body (max 2000), link, branch, needs_permission, dedupe key, read marks [V] |
| Required fields     | notificationId, kind, severity, title, body, dedupeKey, createdAt                                                                 |
| Optional fields     | link, branchId, needsPermission                                                                                                   |
| Field semantics     | Audience limited by needsPermission and branch; unique dedupe key per tenant [V]                                                  |
| Validation rules    | Kind in a closed list of 5 today [V CHECK] (extension needs a migration)                                                          |
| Data classification | Internal to personal                                                                                                              |
| Tenant scope        | Tenant                                                                                                                            |
| Retention           | Owner decision                                                                                                                    |
| Versioning          | 1.0 at first release; additive optional fields only inside a major version; see `16`                                              |
| Compatibility       | Additive optional fields compatible; consumers ignore unknown fields; removal or meaning change is a major version (`16`)         |
| Status              | VERIFIED (shape) / GAP (new kinds)                                                                                                |

## Corrections (ACR-005, ACR-007)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

### One owner per data contract (ACR-005, VF-07)

Rule: the owner is the module that holds the server-side record; the others are consumers or hosts.

| ADC                          | Single owner       | Consumers or hosts               |
| ---------------------------- | ------------------ | -------------------------------- |
| ADC-01 Assistant session     | MOD-006            | MOD-001 (client state)           |
| ADC-03 Message               | MOD-012            | MOD-001 (wire form)              |
| ADC-04 Interaction context   | MOD-006 (assembly) | MOD-005 (hints), MOD-004 (facts) |
| ADC-09 Tool execution result | MOD-009            | MOD-015                          |
| ADC-13 AI usage record       | MOD-016            | MOD-017, MOD-007                 |

### Authority class and branch scope rows for every data contract (ACR-007, VF-23)

Values are assigned from `01` section 3 and each contract's stated purpose and store; the Architecture owner may adjust them through a further change request. Tenant scope is unchanged and stays in each contract.

| ADC    | Authority class (`01` section 3)                                         | Branch scope                                                                            |
| ------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| ADC-01 | Temporary interaction state                                              | Not branch-specific; reads made through it keep the person's branch scope               |
| ADC-02 | Persistent assistant memory                                              | Not stored per branch; content is limited to what the person could see                  |
| ADC-03 | Temporary on the wire; persistent assistant memory when history is on    | As ADC-02                                                                               |
| ADC-04 | Derived (cached bundle keyed by tenant, user, role set, scope, language) | Restricted to the person's branch scope (the key carries scope)                         |
| ADC-05 | Persistent assistant memory                                              | Not branch-specific                                                                     |
| ADC-06 | Persistent assistant memory                                              | Not branch-specific                                                                     |
| ADC-07 | Authoritative (assistant-owned configuration)                            | Not branch-specific                                                                     |
| ADC-08 | Temporary interaction state                                              | Carries the target record's branch; the owner endpoint enforces it                      |
| ADC-09 | Authoritative (audit record of assistant actions)                        | Records the target branch when there is one                                             |
| ADC-10 | Authoritative (approval record, audit class)                             | Bound to the exact payload, including its target and branch                             |
| ADC-11 | Authoritative (audit)                                                    | Records the branch of the action when there is one                                      |
| ADC-12 | Derived (from approved agronomy knowledge)                               | Not branch-specific                                                                     |
| ADC-13 | Derived (usage counts)                                                   | Tenant level, not branch-specific                                                       |
| ADC-14 | Derived (notice)                                                         | Branch field exists; restricted to the branch and to the permission named in the notice |
