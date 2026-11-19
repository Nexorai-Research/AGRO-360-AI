# 08 API Contract Validation

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

29 API contracts validated against the repository route inventory (1,466 routes read from controllers).

| Check                                          | Result                                         | Evidence                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cited existing routes exist                    | PASS: 19 of 19 cited verb-and-path pairs found | route inventory                                                                                                                                                                                                                                                                                      |
| Verified permissions exist on the cited routes | PASS                                           | permission codes in the matrix were read from decorators                                                                                                                                                                                                                                             |
| Proposed routes marked as proposed             | PASS                                           | all `/assistant/*` routes except chat are PROPOSED or GAP in `contracts/05`                                                                                                                                                                                                                          |
| Request and response schemas present           | PASS                                           | 29 of 29                                                                                                                                                                                                                                                                                             |
| Authorization stated                           | PASS                                           | 29 of 29                                                                                                                                                                                                                                                                                             |
| Idempotency stated for state-changing routes   | PASS                                           | all POST, PATCH, DELETE rows state key or idempotent behaviour                                                                                                                                                                                                                                       |
| Versioning stated                              | PASS                                           | `api/v1` plus contract 1.0                                                                                                                                                                                                                                                                           |
| Error vocabulary consistent                    | FINDING                                        | 15 codes not in the platform map; two validation codes in use (VF-06)                                                                                                                                                                                                                                |
| Single owner per API                           | FINDING                                        | 11 of 29 name several (VF-07)                                                                                                                                                                                                                                                                        |
| Duplicate endpoint definitions                 | INFORMATIONAL                                  | the same endpoint appears under several API IDs: GET /ai/recommendations/:id in API-C6, API-E1; POST /ai/actions/:id/approve in API-D3, API-E2; GET /ai/actions/:id in API-D5, API-E1; GET /assistant/proposals/{id} in API-D5, API-E1 (overlap by design: one route serves several lifecycle steps) |
| Conflicting schemas                            | PASS                                           | none found between API-D4, registry routes and modules/INT-15                                                                                                                                                                                                                                        |
| Missing API contracts                          | FINDING                                        | cancel and revoke for registry actions (KC-07), tool catalogue (KC-15), user context (KC-13)                                                                                                                                                                                                         |
| Incompatible contract versions                 | PASS                                           | all 1.0; existing chat contract pinned                                                                                                                                                                                                                                                               |

## Error code mapping proposal (VF-06)

| Catalogue code     | Existing platform code to use [V in STATUS map] | Note |
| ------------------ | ----------------------------------------------- | ---- |
| AMBIGUOUS          | none (new; 409 proposed)                        |      |
| APPROVAL_INVALID   | AI_APPROVAL_INVALID                             |      |
| EXPIRED            | RECOMMENDATION_EXPIRED or APPROVAL_STALE        |      |
| MALFORMED          | AI_ARGS_INVALID or VALIDATION_FAILED            |      |
| MODEL_UNAVAILABLE  | ASSISTANT_UNAVAILABLE                           |      |
| NONE_FOUND         | NOT_FOUND                                       |      |
| PARTIAL            | none (new)                                      |      |
| PROHIBITED         | AI_TOOL_DENIED                                  |      |
| REJECTED           | owner module's own code (pass through)          |      |
| RESTRICTED_CONTENT | none (new; 422 proposed)                        |      |
| TAMPERED           | AI_PAYLOAD_INVALID or PAYLOAD_CHANGED           |      |
| TIMEOUT            | none (new code needs a status mapping)          |      |
| TOO_LATE           | INVALID_STATE                                   |      |
| UNAVAILABLE        | ASSISTANT_UNAVAILABLE or service-specific       |      |
| VERIFY_FAILED      | none (new)                                      |      |
