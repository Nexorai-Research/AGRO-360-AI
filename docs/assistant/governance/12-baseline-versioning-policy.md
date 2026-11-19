# 12 Baseline Versioning Policy

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

## 1. Identification

| Element                       | Rule                                                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline ID                   | `AST-BL-nnn` (assistant baseline, sequential). This baseline: AST-BL-001                                                                                                                       |
| Version                       | `major.minor.patch`. Major: breaking or architectural change or scope change. Minor: approved non-breaking contract or content addition. Patch: documentation correction. This baseline: 1.0.0 |
| States                        | DRAFT, ACCEPTED, FROZEN, SUPERSEDED                                                                                                                                                            |
| Approval reference            | Owner statement or decision record entry that approved it (file and section)                                                                                                                   |
| Creation timestamp            | Date of freeze (a time is added when a version control commit exists)                                                                                                                          |
| Document index                | `02` register plus `baseline-manifest.json` (path, bytes, SHA-256 per file; digest over all)                                                                                                   |
| Change history                | Change record log in `10` section 7                                                                                                                                                            |
| Known limitations             | Listed in the freeze declaration                                                                                                                                                               |
| Accepted risks                | `04`                                                                                                                                                                                           |
| Superseded baseline reference | Previous baseline ID, or none                                                                                                                                                                  |

## 2. Version increment

| Change class (`10`)                                                  | Increment                                |
| -------------------------------------------------------------------- | ---------------------------------------- |
| MINOR DOCUMENTATION CHANGE                                           | patch                                    |
| NON-BREAKING CONTRACT CHANGE, MODULE INTERNAL CHANGE (if documented) | minor                                    |
| CROSS-MODULE, SECURITY-CRITICAL                                      | minor, or major if a frozen rule changes |
| ARCHITECTURAL, BREAKING                                              | major                                    |

Corrections ACR-001 and ACR-002 were applied **before** the manifest of AST-BL-001 1.0.0 was computed, so they are part of version 1.0.0.

## 3. Preservation

Previous approved versions are preserved, never overwritten: a new version is a new manifest; superseded content stays readable and carries a notice (as for the first-round set). Silent overwrite of an approved decision is prohibited.

## 4. Contract versions

Each contract has its own `major.minor` (`contracts/16`); all are 1.0 in AST-BL-001 1.0.0. The baseline version increments when any contract version changes.

## 5. Integrity check

Anyone can recompute each file's SHA-256 and compare with `baseline-manifest.json`; a mismatch means a baseline change without a change request. Files created after the freeze under `docs/assistant/` outside `governance/` are unbaselined until registered.

## 6. Limitation: version control

The documents are currently **untracked files**; no repository commit or tag preserves them. The manifest provides tamper evidence, not history. Preservation of previous versions needs the baseline committed (and tagged) on the owner's instruction (condition C9). No commit has been made.
