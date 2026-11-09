# D3708 — Release Notes & Version Compatibility Policy

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored policy. Support windows are commercial decisions. Not approved. |
| Owner / reviewers | Release manager (owner); Product owner, Support lead, Engineering lead, Commercial owner |
| Sources | D3608, D2709, D3202, D3705 |
| Depends on | Release candidate |
| Required before | Each release |

## 1. Versioning scheme
Platform: `MAJOR.MINOR.PATCH` (semantic). API: path version `/api/v1` with additive evolution inside a version; events: `schema_version` per event type; clients (web, mobile, edge, partner SDK): own versions with minimum supported server version; database schema: migration ledger id; documents (specs) carry their own versions. Every artefact records the commit SHA.

## 2. Compatibility rules
| Surface | Rule |
|---|---|
| Public/partner API | Backward compatible within a major version; breaking change → new major version supported in parallel for the deprecation window |
| Events | Add optional fields only; breaking change → new schema_version published alongside old for the window |
| Edge/mobile clients | Server supports current and N−1 client versions (N configurable); clients below minimum are forced to update; offline journals replay across schema versions through versioned command envelopes |
| Data exports/imports | Templates versioned; older templates accepted during the window |
| Configuration/rules | Rule schema versions migrated automatically with audit |
Compatibility is verified by contract tests and mixed-version tests in CI (D3608).

## 3. Deprecation policy
Announce with minimum notice (proposal: 6 months for API, 3 months for UI features, 12 months for data formats — owner to confirm); mark in docs and responses (`Deprecation`/`Sunset` headers); provide migration guide; telemetry on usage; reminder cadence; removal only after the window and usage check; exceptions for security.

## 4. Support windows
Platform is continuously deployed (SaaS) — one live version. Self-hosted/silo/edge components: supported versions N and N−1 (proposal) with security fixes backported to N−1 for a defined period; end-of-support dates published; customers on unsupported versions receive best-effort support only (commercial terms D3802).

## 5. Release notes standard
Each release publishes: version/date; summary; **new features** (with feature IDs/links); **improvements**; **fixes**; **changes affecting users** (behaviour, permissions, defaults); **migrations/upgrade steps** (admin actions, downtime); **deprecations and removals** (with dates); **known issues and workarounds**; **security notes** (non-exploitative); **compatibility** (minimum client versions, API/event versions); **configuration/feature flags** introduced; rollback notes where relevant. Audience-specific views: end-user digest (local languages), admin notes, developer/partner changelog.

## 6. Production process
Draft from merged change records (conventional commit/PR labels tied to feature IDs); reviewed by product, support and security (for security-relevant items); translated for user digests; published before or with rollout (in-app "what's new", email, portal, status page for maintenance); archived and searchable; known-issue list maintained and linked from support.

## 7. Communication timing
Major/breaking: advance notice per deprecation policy plus reminders; regular releases: at rollout; hotfixes: concise note; emergency security: after mitigation with appropriate detail.

## 8. Compatibility matrix (maintained table)
Server version × web/mobile/edge client versions × API versions × schema versions, with status (supported / deprecated / unsupported) and dates. Published for admins and partners.

## 9. Quality checks
Release notes lint (required sections), link checks, feature ID validity (D3701), translation completeness for user digests, review sign-off recorded.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3708-OD-01 | Notice periods and support windows (N, N−1 length) | Commercial + Product |
| D3708-OD-02 | Languages for user release notes | Product |
| D3708-OD-03 | Public vs customer-only changelog | Product + Legal |

## 11. Acceptance criteria
- AC-D3708-01: Every release has notes meeting §5 before rollout.
- AC-D3708-02: Compatibility matrix is current and verified by CI tests.
- AC-D3708-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
