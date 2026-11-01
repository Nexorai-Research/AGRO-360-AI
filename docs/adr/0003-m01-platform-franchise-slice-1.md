# ADR 0003 - M01 Platform & Franchise Management, slice 1 (franchise core)

Status: **PROPOSED - implementation decisions awaiting owner approval** (the owner chose the recommended option for items 1-4 in the working session; this ADR records them with their open follow-ups, it is not an approval record).
Refines: SAD V3.0 §6.3 (DAG, L0), §7.1 (platform_admin audited path), §8.5 (outbox); Doc 25 §3; Doc 21 §1/§4; D3607; refined UC spec M01 V1.1 (UC-001..003, 005..008, 010, 011, 018, 422).

## Scope of slice 1

| In                                                                                                                                                                                                                                                                                                                                                                                          | Out (explicitly not done)                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| UC-001 create franchise, UC-002 id/code, UC-003 provisioning **orchestration + port**, UC-005 list/search, UC-006 detail (honest "unavailable" metrics), UC-007 edit with optimistic locking, UC-008 suspend/reactivate + request gate, UC-010 plans + immutable versions, UC-011 assign plan + overrides, UC-018 audit log + viewer, UC-422 entitlement evaluation/`EntitlementCheck` port | UC-004 admin invite (needs M02/M14), UC-012 limit enforcement and UC-423 metering (counting rules open), UC-013 platform users/2FA (M02), UC-015 global masters, UC-009/016/019/424 (R5), UC-014/017/020/421 (R6), tenant self-service, UI |

## Decisions

1. **Scope** - franchise core only (owner choice). Everything else above keeps its status NOT STARTED.
2. **Activation (M01-OD-01)** - `DRAFT -> ACTIVE` once provisioning is complete; no new state. The existing four states of D2702 are kept. Admin-invite status is tracked separately and is currently reported as `NOT_AVAILABLE` (no M02). _Open:_ whether to add `PENDING_ACTIVATION` later.
3. **Franchise code and id (M01-OD-04)** - franchise id (`FR-000001`) and code are immutable (database trigger + column privilege + API rejects the field). Code is unique case-insensitively. _Open:_ sequence gap policy (ids may skip after a rolled-back create).
4. **Cross-module provisioning (UC-003)** - M01 is DAG layer L0 and may not call or write other modules (INV-08). Day-one defaults are created by **provisioners** that M02/M03/M10 register in a `ProvisionerRegistry` (public port of M01, dependency inversion: lower layers _implement_ M01's port). Each step runs in its own tenant transaction as `agro_app` (RLS = the new franchise), is idempotent by contract, and is leased so concurrent retries cannot run it twice. The franchise stays `DRAFT` (the request gate refuses it) until **every registered step is DONE**. With **no provisioner registered the franchise activates immediately** - so UC-003's acceptance criterion ("new tenant can bill without extra setup") is **not met until M03/M10/M02 register their provisioners** (tracked below).
5. **Platform database access (SAD §7.1)** - new role `agro_platform`: NOLOGIN in the migration, NOBYPASSRLS, privileges only on `platform.*` (+ INSERT on `shared.outbox_message`, still pinned to one tenant by RLS). It has **no** access to org/catalogue/inventory/finance/sales or tenant audit data (tested). `agro_app` is not widened. Credentials are separate (`PG_PLATFORM_USER/PASSWORD`; dev password set by `env:seed` only).
6. **Scope separation** - tokens that mix a franchise claim with a platform role are rejected at verification and by `decide()`. A platform operator must have an attributable (UUID) subject. Platform permissions: `platform.franchise.{create,read,update,suspend,pii}`, `platform.plan.{read,manage}`, `platform.subscription.manage`, `platform.entitlement.manage`, `platform.audit.read`. Support holds read-only (`franchise.read`, `plan.read`) and sees masked contact data.
7. **Entitlements (M01-OD-06, proposed precedence)** - key model `module.<code>` (boolean) / `limit.<name>` (integer, `null` = unlimited). Assigning a plan **copies** the plan version's entitlements into a tenant-scoped snapshot (so plan edits/retirement never change an existing franchise and the tenant role never reads the global catalogue). Effective value = latest-created override whose window contains _now_, else the snapshot, else **deny** (module off / limit 0), never "unlimited". Core modules `identity` and `org` are always on. A plan version can be published only if it defines **every** key explicitly. Published versions are immutable (trigger).
8. **Lifecycle enforcement** - the API's `AuthGuard` refuses tenant-scope requests unless the franchise is `ACTIVE` (`FRANCHISE_SUSPENDED` / `FRANCHISE_TERMINATED` / `FRANCHISE_NOT_ACTIVE`, all 403, fail-closed). Status is cached per API instance for 15 s (invalidated immediately on suspend/reactivate on that instance), so other replicas converge well inside UC-008's 60 s. _Not covered here:_ Keycloak login/refresh-token revocation (M02) and skipping scheduled jobs (M16) - both consume `FranchiseSuspended`/`TenantDirectory`.
9. **Platform idempotency and audit** - `platform.idempotency_record` keyed by `(actor, scope, key)` (a tenant does not exist yet at create time). Audit rows are written in the same transaction as the action (fail-closed, tested), append-only, per-row hash; PII in diffs is stored only as a hash prefix. _Open (M01-OD-12):_ hash chain, retention, read-event auditing, denied-attempt auditing.
10. **Time** - all "now" comparisons for entitlements are done in SQL on the database clock (microsecond precision); a defect found during testing (JS millisecond truncation hid a same-transaction assignment) is covered by a regression test.

## Values that are used as written in the specification, not invented

Mobile = 10 digits and franchise code = 3-12 uppercase alphanumerics (UC-001 §7); GSTIN structure = 15 characters with the state prefix matching `stateCode` (**structure only: the check character is not verified and the state code is not validated against a master until UC-015 exists**); suspension reason >= 10 characters (UC-008); page size <= 200 (D2709). No price, currency, tax rule, grace period, retention period or plan content is defined by this slice; plan prices are optional and must carry an explicit currency.

## Open decisions raised or confirmed by this slice (owner needed)

| ID              | Question                                                                  | Why it matters now                                                                    |
| --------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| M01-OD-02       | Global vs per-franchise uniqueness of admin email/mobile                  | Create does **not** reject a duplicate admin identity; only code and GSTIN are unique |
| M01-OD-03       | Invite delivery boundary / resend policy                                  | `FranchiseCreated` carries the admin contact id; invite is M02/M14 work               |
| M01-OD-05       | Provisioning template versioning and customisation protection             | Steps record a template version but a DONE step is never re-run on a version change   |
| M01-OD-06       | Entitlement precedence (proposed above) and back-dating                   | Past-dated assignments are refused; add-ons are not modelled                          |
| M01-OD-07       | What counts toward a usage limit                                          | Blocks UC-012                                                                         |
| M01-OD-12       | Audit retention / tamper evidence / export                                | Per-row hash only                                                                     |
| M01-OD-16 (new) | Unit of the AI quota (`limit.ai_quota_units`) and storage (bytes assumed) | Plan content                                                                          |
| M01-OD-17 (new) | State master and GSTIN check-character validation                         | Needs UC-015 + tax reviewer                                                           |
| M01-OD-18 (new) | Registration order and required set of provisioners (M02, M03, M10)       | UC-003 acceptance                                                                     |
| M01-OD-19 (new) | Whether suspension may be read-only instead of blocking                   | Currently blocks all API access                                                       |

Note: M01-OD-01..15 exist in the refined UC spec but **not** in the Open Decisions Register; the register should be updated by the owner.

## Consequences

- Migration `0008_platform_franchise_core.sql` (forward-only; `agro_platform` login is created by `env:seed` in dev, by the environment's secret process elsewhere).
- New conformance entries CR-021..CR-024.
- The request gate adds one cached read per tenant per 15 s to authenticated tenant requests.

## Addendum - metering and limit guard (migration 0009)

`recordUsage` (UC-423) records monthly usage atomically: idempotent per `(tenant, metric, eventKey)`, counter row locked so parallel requests cannot overshoot, `PLAN_LIMIT_REACHED` (HTTP 402) records nothing, corrections are negative events. The month is the UTC calendar month (proposed, **M01-OD-20**). `assertWithinLimit` (UC-012) checks a count supplied by the owning module; what is counted stays open (M01-OD-07). Per-item status: `docs/modules/M01-status.md`.
