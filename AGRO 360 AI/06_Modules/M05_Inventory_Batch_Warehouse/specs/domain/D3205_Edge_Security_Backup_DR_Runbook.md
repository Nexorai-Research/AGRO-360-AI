# D3205 — Edge Security, Backup & DR Runbook

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored runbook skeleton with concrete procedures to be rehearsed. No drill has been performed. Not approved. |
| Owner / reviewers | Edge/platform lead (owner); Security owner, Support lead, Branch operations lead |
| Sources | D3202, D3203, D3603, D3604; Doc 17 |
| Depends on | D3202; security baseline |
| Required before | Edge release (R8) |

## 1. Scope
Security, backup/restore and disaster procedures for branch edge devices and their local data.

## 2. Device trust lifecycle
Enrol (admin approval + enrolment code → device identity) → active → suspended (admin) → revoked (lost/stolen/decommissioned) → retired (wiped). Inventory of devices per branch with owner, model, OS, app version, last seen, last sync, encryption status.

## 3. Procedures
### 3.1 Lost or stolen device
1. Branch reports → support verifies identity → **revoke device** in console (immediate for server side).
2. Server rejects its tokens and pushes remote-wipe instruction (executed at next connection); local data also expires after the idle limit.
3. Review commands received from the device since last trusted time; flag suspicious ones.
4. Re-enrol replacement; restore from server and unsynced backup if available.
5. Incident record; notification decision by Legal if personal data exposure is possible.
### 3.2 Device failure (hardware)
Replace device, enrol, pull data; retrieve unsynced journal from local backup copy (3.3) or the failed disk if readable; reconcile (D3203).
### 3.3 Local backups
Encrypted local journal/DB backup every N minutes to a second location in the branch (USB/NAS) and on each shift close; retention rotation; backup integrity check; keys protected separately from backup media. Restore procedure tested per branch type.
### 3.4 Corrupted local store
Stop app → copy store aside → run integrity check → attempt repair/export journal → else restore from backup → rebuild reference data via full resync → reconcile and review.
### 3.5 Branch disaster (fire, flood, long outage)
Switch to alternate device/branch or paper fallback (D3204); central data remains authoritative; after recovery, enrol new devices and reconcile; business communication via owner.
### 3.6 Central outage
Edge continues within offline limits; incident comms; on recovery, controlled sync with rate limiting to avoid surge; verification of counts.
### 3.7 Compromised credentials/keys
Rotate device keys, revoke tokens, force re-enrolment where needed; investigate through audit logs.

## 4. Security hygiene for devices
OS updates and supported versions; disk encryption; screen lock; least-privilege OS account; antivirus/EDR where available; USB policy; kiosk mode for POS where feasible; network segmentation for printers/scanners; Wi-Fi security; no shared logins.

## 5. Drills and evidence
Quarterly drill set: revoke/wipe, device replacement, restore from local backup, corrupted-store recovery, central-outage recovery. Each drill records date, participants, steps, timing, issues, fixes. Targets for recovery times are owner decisions (D3603).

## 6. Roles
Support (revocation, guidance), Branch manager (physical custody, first report), Security (incident), Engineering on-call (technical recovery), Owner (business decisions).

## 7. Metrics
Devices without recent sync, unencrypted devices, outdated app versions, backup success rate, time to revoke after report, drill pass rate.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3205-OD-01 | Local backup frequency and media | Operations |
| D3205-OD-02 | Idle expiry and wipe thresholds | Security |
| D3205-OD-03 | Recovery time targets for edge | Product + Ops |
| D3205-OD-04 | EDR/MDM tooling | Security |

## 9. Acceptance criteria
- AC-D3205-01: Each procedure in §3 rehearsed with recorded timings.
- AC-D3205-02: A revoked device cannot sync or read data after wipe/expiry in tests.
- AC-D3205-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
