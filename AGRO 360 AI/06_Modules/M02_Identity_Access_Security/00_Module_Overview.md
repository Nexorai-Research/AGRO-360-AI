# M02 - Identity, Access & Security

| | |
|---|---|
| Database schema | `identity` |
| First release | R0 |
| Use cases owned | 19 |
| Features owned | 11 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Authentication, sessions, MFA, roles, permission matrix, branch scoping, approval limits, devices, security monitoring.

## Aggregates / lifecycle

User
Role & PermissionGrant
Session/RefreshToken (rotating)
Device (REGISTERED→REVOKED)
ApprovalPolicy
SecurityIncident

## Commands

Login, Logout/RevokeSession, RotateRefreshToken, EnrollTOTP, AssignRole, RegisterDevice, RevokeDevice

## Events

UserLoggedIn, SessionRevoked, RoleChanged, DeviceRevoked, LoginAnomalyDetected

## Queries / read models

ActiveSessions, PermissionMatrix, AuditByUser

## Depends on (public ports only)

Keycloak/OIDC (adapter); Notifications (M14)

## Data classification

Credentials/secrets, personal data, security events

## Key invariants

Default-deny; tenant from verified token only; lockout/brute-force protection; no self-approval; permission checks in application layer.

## Domain documents

Doc 26, Doc 27, Doc 07, D3604, D3605

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
