# D3202 — Edge Runtime & Local Store

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored design; encrypted SQLite edge is a proposed direction (TECH-013), unproven until prototyped. Not approved. |
| Owner / reviewers | Edge/platform architect (owner); Security owner, Frontend lead, QA lead |
| Sources | Blueprint V1.0 §9.5; Technology Specification V2 §5; Doc 04 §10; D3201 |
| Depends on | D3201; deployment profiles |
| Required before | Edge implementation (R8) |

## 1. Scope
The branch-side runtime: packaging, local API, encrypted local database, command journal and outbox, sync agent, device identity, key lifecycle, local printing/device access, upgrades, diagnostics and recovery.

## 2. Components
| Component | Responsibility |
|---|---|
| Client (POS UI) | Same React app (PWA/desktop shell) talking to the local API when offline or always (hybrid) |
| Local API | Subset of domain commands for allowlisted OFFLINE_POSTABLE/DRAFTABLE actions; same validation rules as server where possible (shared packages) |
| Local store | Encrypted SQLite (WAL) with tables: cached reference data, local documents, command journal, outbox, sync checkpoints, number blocks, device config |
| Sync agent | Pushes journal/outbox, pulls deltas, handles retries/backoff, reports state |
| Device adapters | Printer, scanner, scale; offline-capable |
| Updater | Signed updates with staged rollout and rollback |

## 3. Local data rules
1. Local database is **not a second source of truth**: it holds provisional state plus cached copies; server adjudicates.
2. Atomic local transaction writes command + local projection + outbox entry together.
3. Cached reference data has version/etag, scope (branch/warehouse) and freshness; the UI shows staleness.
4. Local stock projection is advisory; large deviations trigger resync.
5. Data minimisation: only data needed for allowed offline commands is cached (e.g., customers with active credit status snapshot, not full histories).
6. Local data expiry: wipe after configured idle period, remote wipe on revoke.

## 4. Security
- Encryption at rest (SQLCipher or OS-protected store); key hierarchy: device key in OS keystore/TPM-equivalent, wrapped data key, rotation procedure; no key in the application bundle.
- Device registration: enrolled by an admin (code + approval), device certificate/identity, bound to tenant and branch; revocation takes effect at next sync and by local expiry.
- Offline authentication: cached credentials hash/PIN with lockout; role limits (D3201 offline roles); biometric optional.
- Integrity: signed config and updates; tamper detection on journal (hash chain); logs without personal data.

## 5. Sync protocol (summary; detail D3203)
Authenticated TLS; push batch of commands with sequence numbers; server dedupes on (tenant, device, idempotency key); responses per command: ACCEPTED, REJECTED(reason), CONFLICT; pull deltas by cursor.

## 6. Packaging options (decision open)
(a) PWA with IndexedDB only — limited durability/encryption guarantees, suitable for read-mostly/draft; (b) desktop shell (Windows) bundling local API + SQLite — best for POS; (c) Android app. Proposal: (b) for branch POS, (a)/(c) for mobile read/draft per D3504. Browser storage is not used as the authoritative store for postable commands.

## 7. Operations
Health endpoint and diagnostics bundle (no personal data); logs rotation; backup of local journal to branch NAS/USB encrypted (D3205); upgrade and schema migration of local store with rollback; recovery from corrupted store (rebuild from server + unsynced journal export); time sync checks (clock skew detection).

## 8. Performance hypotheses
Local sale commit < 100 ms; startup < N seconds on low-end hardware (target set by benchmark); journal size limits; vacuum policy.

## 9. Tests
Crash during local transaction (no partial state); power loss in WAL; key rotation; device revocation; clock skew; upgrade/rollback; corrupted DB recovery; large journal replay; encryption verification (file not readable); adapter failures.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3202-OD-01 | Packaging (desktop shell vs PWA vs both) | Architect + Product |
| D3202-OD-02 | SQLCipher vs OS-level encryption | Security |
| D3202-OD-03 | Supported OS/hardware baseline | Product |
| D3202-OD-04 | Local data retention/expiry values | Security + Product |

## 11. Acceptance criteria
- AC-D3202-01: Prototype proves encryption, WAL durability and crash recovery.
- AC-D3202-02: Device enrol/revoke/expire flows pass tests.
- AC-D3202-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
