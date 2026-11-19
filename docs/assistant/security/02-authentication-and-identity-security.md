# 02 Authentication and Identity Security

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

## 1. Existing identity architecture [V]

| Topic                           | Finding                                                                                                                                                                                                                     | Evidence                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Protocol                        | OIDC bearer tokens issued by the identity provider (Keycloak)                                                                                                                                                               | `README.md`, `packages/keycloak`, `packages/auth`                                                   |
| Token validation                | Signature by remote key set (algorithms RS256, ES256, PS256), issuer, audience, required `exp` and `sub`, clock tolerance 5 s, maximum lifetime (exp minus iat) 24 h default; cause of failure never revealed to the caller | `packages/auth/src/jwt.ts`                                                                          |
| Subject mapping                 | Tenant claim must be a valid UUID unless platform staff; tokens mixing platform and franchise scope are refused; missing subject refused                                                                                    | `toSubject` in `jwt.ts`                                                                             |
| Identity propagation            | Verified subject becomes the request context (tenant, actor, correlation id) used by `withTenant` for every transaction                                                                                                     | `packages/kernel/src/tenant.ts`, `toRequestContext`                                                 |
| Directory resolution            | Permissions, branch scope and active or deactivated state resolved from the franchise directory, cached for seconds per instance, invalidated on identity writes on the same instance                                       | `apps/api/src/access-resolver.ts`                                                                   |
| Franchise status                | Suspended, terminated or inactive franchises refused on every request (short cache)                                                                                                                                         | `apps/api/src/tenant-gate.ts`                                                                       |
| Session management              | List sessions, revoke own session, logout everywhere, unlock, MFA reset (identity-provider backed), security preferences and policy, device registry, security events and incidents                                         | `apps/api/src/security.controller.ts`, `modules/identity/src/application/security.ts`, `devices.ts` |
| Revocation on deactivation      | Sessions of a deactivated user are revoked by the worker (live-verified per register)                                                                                                                                       | `docs/architecture/conformance-register.md` CR-026                                                  |
| Authentication failure handling | Generic error for the caller; failures and denials logged                                                                                                                                                                   | `jwt.ts`; commit `25feb51`                                                                          |
| Rate limiting                   | Per address before sign-in and per user after; in process memory                                                                                                                                                            | `apps/api/src/rate-limit.ts`                                                                        |
| Other trust domains             | Farmer portal token (one customer, one franchise), public API key (read-only, scoped, per-key limit), metrics bearer token                                                                                                  | `portal.controller.ts`, `public-api.controller.ts`, `ops.controller.ts`                             |
| Administrative access           | Franchise Admin role; platform staff tokens carry platform scope                                                                                                                                                            | `modules/identity/src/domain/identity.ts`, `jwt.ts`                                                 |

## 2. Gaps relevant to the assistant

IG-1 Per-instance directory cache means revocation converges in seconds across instances (SI-11). IG-2 Transitional path: a token with no directory entry still gets permissions from its token roles (CR-025). IG-3 Rate limits per instance (SI-05). IG-4 Session expiry equals the identity provider's token lifetime up to the 24 h cap; assistant-specific idle expiry does not exist.

## 3. Requirements for the assistant

| ID    | Requirement                                                                                                                                                                 |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ID-R1 | The assistant uses only the existing verified-token boundary; no assistant-specific login, token or key is created (SEC-AUTH-01)                                            |
| ID-R2 | Identity, role and tenant are never taken from conversation, memory, tool arguments or model output (SEC-AUTH-04)                                                           |
| ID-R3 | Assistant proposals and approvals expire with the session and after a short limit; the limit value is a decision to be measured (MD-03) (SEC-AUTH-06)                       |
| ID-R4 | Revoked sessions and deactivated users lose assistant access within the existing revocation window; the window is documented in the acceptance record (SEC-AUTH-05)         |
| ID-R5 | Failures give a generic message and are logged without token content (SEC-AUTH-03)                                                                                          |
| ID-R6 | Assistant administration uses existing governance permissions (`ai.governance.manage`, `ai.audit.view`) and is audited (SEC-AUTH-08)                                        |
| ID-R7 | Portal tokens and API keys are rejected by assistant routes until PD-03 is decided (SEC-AUTH-07)                                                                            |
| ID-R8 | Account protection (lockout, MFA, password policy) remains the identity provider's and the existing security policy's; the assistant never handles credentials (SEC-DAT-03) |
| ID-R9 | Voice and screen features never capture credentials, one-time codes or identity numbers (SEC-DAT-03)                                                                        |

## 4. Identity flow for one assistant turn

```
bearer token -> verify (signature, issuer, audience, exp, lifetime, tenant) -> franchise status gate
 -> directory access (permissions, scope, active) -> request context (tenant, actor, correlation id)
 -> every module call and store access carries that context; nothing is added by the model
```
