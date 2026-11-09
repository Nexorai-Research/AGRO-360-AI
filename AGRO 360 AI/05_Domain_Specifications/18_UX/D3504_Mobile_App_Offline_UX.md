# D3504 — Mobile App & Offline UX

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored mobile UX design. Mobile scope at launch is an open owner decision. Not approved. |
| Owner / reviewers | UX lead / mobile lead (owner); Product owner, Security owner, QA lead |
| Sources | D3201–D3204, D3501–D3502; UC-142, 214, 220, 265, 275, 159 |
| Depends on | D3201–D3204; D3501–D3502 |
| Required before | Mobile release (R8; owner PWA earlier optional) |

## 1. Apps and roles
| App | Users | Core jobs |
|---|---|---|
| Owner / manager app | FA, BM | Dashboard, approvals, alerts, stock/credit lookups |
| Field officer app | FO | Farmer lookup, visit log, crop plan, collections, photos, tasks |
| Stock / scanner app | IK | Receive, count, transfer with camera/barcode scanning |
| Farmer/customer app or PWA | FM | Bills, dues, advisories, reminders, orders (S04) |
Technology: Flutter (Technology Spec V2) for field/stock apps; PWA acceptable for owner and farmer views; decision per app recorded in D3503/D3202.

## 2. Offline classes (from D3201)
Mobile apps follow the same allowlist: readable cached data, draftable tasks (visit notes, counts, receipts drafts), limited postable actions only where D3201 permits (e.g., cash receipt capture), all else online-only. Unsynced items are visible and countable.

## 3. UX patterns for connectivity
Persistent status chip (Online / Syncing / Offline / Needs attention) with unsynced count and last sync; offline-safe forms (save locally first, "queued" badge); conflict inbox with guided resolution; background sync with battery/data awareness; explicit "sync now"; clear messages when an action requires connectivity; no blocking spinners for queueable actions; retry visibility.

## 4. Device permissions
Request just-in-time with rationale: camera (scan/photo), location (visit check-in — optional, consent), notifications, storage, Bluetooth (scanner/printer), biometrics (unlock). App works with permissions denied where feasible (manual entry). Permission state shown in settings.

## 5. Key flows
- **Field visit:** pick farmer (cached) → check-in (optional location) → notes/photos/voice (later) → follow-up task → saved offline → sync.
- **Receiving/count:** scan items → quantities → batch/expiry photo → submit; discrepancies flagged; works offline as draft.
- **Approvals:** push notification → evidence view → approve/reject (online only, requires fresh state).
- **Collections:** show dues → record promise/cash receipt (policy) → printed/shared receipt via paired printer or message when online.

## 6. Security
Encrypted local storage; app lock (PIN/biometric); device binding and remote revoke; screenshot restrictions on sensitive screens; session timeout; no sensitive data in notifications; secure update channel; jailbreak/root detection policy (decision).

## 7. Accessibility and language
Large touch targets; high contrast; scalable text; screen reader labels; Marathi/Hindi/English; voice input optional; low-literacy-friendly icons; low-bandwidth mode (compressed images, deferred uploads).

## 8. Performance
Cold start and screen transitions measured on low-end Android reference devices; image compression; incremental sync; storage quotas and cleanup; battery profiling.

## 9. Tests
Offline/online transitions; interrupted sync; conflict flows; permission denial paths; device revoke; low-storage; battery saver; accessibility audits; field testing in poor connectivity (D3505); upgrade/migration of local DB.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3504-OD-01 | Mobile scope and sequence (owner app first?) | Product owner |
| D3504-OD-02 | Flutter vs PWA per app | Architect |
| D3504-OD-03 | Root-detection and MDM policy | Security |
| D3504-OD-04 | Minimum supported Android/iOS versions | Product |

## 11. Acceptance criteria
- AC-D3504-01: Offline and conflict flows work in field tests with real devices.
- AC-D3504-02: Unsynced data is always visible and never lost.
- AC-D3504-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
