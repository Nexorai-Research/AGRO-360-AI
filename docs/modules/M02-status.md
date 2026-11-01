# M02 Identity, Access & Security - status tracker

Updated: 2026-11-02. Evidence = automated tests (`npm run verify`). Nothing is ACCEPTED. Design record: ADR 0004. Legend: DONE / PARTIAL / PENDING / BLOCKED (decision or another module needed) / IdP (delivered by Keycloak configuration, not application code).

| UC     | Title                               | Rel. | Status            | Notes                                                                                                                                   |
| ------ | ----------------------------------- | ---- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| UC-021 | Login with franchise code           | R0   | IdP + PENDING     | Keycloak realm exists (dev). Franchise-code resolution and platform login route not built; the API gate refuses suspended franchises    |
| UC-022 | Logout / revocation                 | R0   | PENDING           | Needs the IdP adapter consuming `UserDeactivated`; directory deactivation already blocks API access on the next request                 |
| UC-023 | Refresh rotation                    | R0   | IdP               | Keycloak rotating refresh tokens; configuration and test pending                                                                        |
| UC-024 | Forgot / reset password             | R0   | IdP + BLOCKED     | Needs M14 channels (SMS/email)                                                                                                          |
| UC-025 | Password policy                     | R0   | IdP + BLOCKED     | Policy scope open (M02-OD-05)                                                                                                           |
| UC-026 | TOTP 2FA                            | R5   | IdP               | MFA roles open (D2711-OD-01 / M02-OD-06)                                                                                                |
| UC-027 | Franchise users                     | R0   | DONE (API)        | Create/edit/deactivate/reactivate, seats, last admin, duplicates. Invite delivery pending (M14/IdP); no UI                              |
| UC-028 | Custom roles                        | R0   | DONE (API)        | Clone/rename/delete rules, system roles immutable, delegation                                                                           |
| UC-029 | Permission matrix                   | R0   | PARTIAL           | Catalogue (5 identity codes), licence-aware matrix, server enforcement done; other modules' codes arrive with their modules             |
| UC-030 | Branch scoping                      | R0   | PARTIAL           | Directory scope resolved and fail-closed; a `BranchScopeGuard` for branch-scoped business endpoints needs those endpoints (M05/M07)     |
| UC-031 | Sessions / devices                  | R5   | PENDING           | Needs IdP session API adapter                                                                                                           |
| UC-032 | Brute-force lockout                 | R0   | IdP + PENDING     | Keycloak `bruteForceProtected` is on in dev; unlock endpoint pending                                                                    |
| UC-033 | Profile / preferences               | R0   | PENDING           | Not started (photo storage decision M02-OD-14)                                                                                          |
| UC-034 | Approval limits                     | R0   | PARTIAL           | Role limits and approval requests with maker-checker done; domain services (sales/purchase/inventory) not wired; expiry/escalation open |
| UC-035 | Tenant isolation                    | R0   | DONE (foundation) | RLS forced on all identity tables; isolation tests extended; every route default-deny                                                   |
| UC-398 | Device registration / revocation    | R5   | PENDING           |                                                                                                                                         |
| UC-399 | Device permissions                  | R8   | PENDING           |                                                                                                                                         |
| UC-403 | Security incident workflow          | R4   | PENDING           |                                                                                                                                         |
| UC-404 | Session / device anomaly monitoring | R4   | PENDING           |                                                                                                                                         |

## Cross-cutting

- Transitional token-role path for users without a directory entry (CR-025): PENDING removal.
- `env:seed` does not create directory users for the demo tenants: PENDING.
- Franchise creation now registers `identityProvisioner` by default (part of CR-021); M03/M10 provisioners still PENDING.
- Platform console / franchise admin UI: PENDING.
