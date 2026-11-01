# ADR 0004 - M02 Identity, Access & Security, slice 1 (directory, roles, access resolution)

Status: **PROPOSED - implementation decisions awaiting owner approval.** Refines SAD V3.0 §6.3 (L1), §10, ADR-A2 (Keycloak), Doc 26/27, refined UC spec M02 V1.1 (UC-027..030, 034, 035). Design record only, not an approval.

## Decisions

1. **Authentication stays in Keycloak (ADR-A2).** Login, refresh-token rotation, password reset/policy, MFA and brute-force lockout (UC-021..026, 032) are IdP configuration plus an adapter (M16/M02 later), not application code. This slice owns what the application owns: the franchise **user directory**, roles, the permission matrix, branch scope, approval limits and approval requests.
2. **Permissions are resolved server-side from the directory.** The token `sub` joins to `identity.user_account.keycloak_sub`; permissions = union of the user's role permissions; branch scope = `user_branch` or `all_branches`. A directory user that is `DEACTIVATED` / `PENDING_INVITE` is refused (`USER_DEACTIVATED` / `USER_NOT_ACTIVE`, 403) on the next request. A user with **no directory entry** still falls back to the token's roles (transitional, CR-025) so existing dev tokens keep working. A user with no branch and no `all_branches` matches **no** branch (fail closed, never "all").
3. **Permission codes** follow CF-05: `identity.user.manage` (spec `user.manage`), `identity.role.manage` (`role.manage`), `identity.security.manage` (`settings.security`), `identity.approval.review` (`approval.review`). The catalogue is a global table seeded by migration; other modules add their codes by migration.
4. **System roles** (9) are created per franchise by `identityProvisioner` (registered in M01's `ProvisionerRegistry`, closing part of CR-021), are immutable, and are customised only by cloning. Business permissions are added by the owning modules.
5. **Delegation** - an actor cannot put a permission in a role, or assign a role, carrying a permission the actor does not hold. Unknown or unlicensed (module disabled in M01) permissions are reported first.
6. **Seats** - `limit.users` is enforced through M01's `assertWithinLimit` in the same transaction as the insert, under a per-franchise advisory lock; **every user not DEACTIVATED counts** (proposed, M01-OD-07). Reactivation re-checks.
7. **Last admin (M02-OD-08 proposed)** - the last non-deactivated Franchise Admin cannot be deactivated or lose the role (all paths, not only self-removal); serialised with the same lock.
8. **Branches** - `user_branch.branch_id` has no FK because `org.branch` belongs to M03, above M02 in the DAG (INV-08). Existence is checked through a `BranchDirectory` port implemented by the org module and wired at composition.
9. **Approvals** - requests bind to a payload hash; the decider must hold `identity.approval.review`, cannot be the requester (application **and** database CHECK), and must present the hash they reviewed; repeating a decision is an idempotent no-op. Expiry, escalation and policy-snapshot behaviour are **not** defined (M02-OD-15).
10. **Unset limits** - a role without a limit row returns `null`; whether that means "no limit" or "needs approval" is decided by the calling domain service and is open (M02-OD-15).
11. **Events** (ids only, no PII): `UserCreated`, `UserAccessChanged`, `UserDeactivated`, `UserReactivated`, `RoleChanged`, `ApprovalRequested`, `ApprovalDecided`. The IdP adapter consumes `UserDeactivated` to revoke Keycloak sessions (built in the completion addendum below).

## Open decisions raised or confirmed (owner needed)

M02-OD-01/07 identifier uniqueness (this slice: username, mobile and email unique **per franchise**, case-insensitive); M02-OD-03 access-token revocation (this slice: directory check per request, 10 s cache per instance); M02-OD-09 invite expiry/delivery; M02-OD-10 default branch when a request omits it; M02-OD-11 `all_branches` as a user flag only (no role-level grant); M02-OD-15 approvals. New: **M02-OD-18** directory-first creation with IdP link later; **M02-OD-19** whether a user may hold several admin-level roles.

## Addendum - completion slice (migration 0011)

12. **IdP port + adapter.** `IdentityProvider` (module port) is implemented by `packages/keycloak` (Admin REST, idempotent, never echoes response bodies, refuses to adopt an account of another franchise). The worker consumes `UserCreated` / `UserDeactivated` / `UserReactivated` (exactly-once effect via `processed_event`): create account, link, invite, disable + revoke sessions.
13. **Login name** in the single realm is `<username>@<franchise code>` (lower-case), composed by the login screen from the franchise-code field (UC-021). Proposed (M02-OD-01).
14. **Realm settings** applied by `env:keycloak`: 15-minute access token, 7-day session, rotating single-use refresh tokens, brute-force lockout 5 failures / 15 minutes for 15 minutes. Verified live. Per-franchise password policy and per-franchise MFA mandates cannot be expressed in one realm; they are stored (floors enforced) and need a custom authenticator or a different realm strategy - **open (M02-OD-05/06)**.
    14a. **Strict mode.** The API entrypoint no longer trusts token roles for tenant users without a directory entry (`IDENTITY_TOKEN_ROLE_FALLBACK=true` re-enables the transitional path).
15. **Devices** authenticate with `X-Device-Id` + `X-Device-Key` (key shown once, SHA-256 stored, constant-time compare); revoked is final; an allow-list can only narrow the owner's permissions.
16. **Anomaly rules** (PROPOSED thresholds): 5+ failed logins from 3+ addresses within 15 minutes, or any token reuse, open one incident per rule and subject.
