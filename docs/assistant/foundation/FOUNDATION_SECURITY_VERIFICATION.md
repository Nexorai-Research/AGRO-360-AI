# Foundation Security Verification

| Control                              | Evidence                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant from token only               | Tenant id in body and `x-tenant-id` header ignored; row written to the token's franchise only; forced RLS view shows one tenant.      |
| Authentication                       | 401 for no token, wrong audience, malformed token.                                                                                    |
| Authorization                        | Role matrix over 9 roles: 403 exactly when the permission is missing. Server-side review removes tools the role may not use (DENIED). |
| Model output is only a request       | Unknown tools, bad arguments, bad payment mode and denied roles never reach the browser; counted by reason.                           |
| No direct data mutation by the model | Fitness test: assistant server files contain no SQL and no business-module imports; tools run in the browser with the person's token. |
| Provider secrets and text            | Failures give fixed sentences; provider text and key asserted absent from responses.                                                  |
| Audit                                | One append-only row per turn; no message text; UPDATE and DELETE rejected for the application role.                                   |
| Telemetry content                    | Metrics carry fixed labels only; conversation markers asserted absent.                                                                |
| Abuse limits                         | 30 per minute per person (the 31st gets 429, others unaffected); quota and kill switch stop before the model call, with no row.       |
| Safe default                         | No live financial execution added; payments stay a confirmation card plus the existing API permission check.                          |

Residual risks: see known limitations (no server-side approval for payments, in-process rate limit, no message caps beyond existing).
