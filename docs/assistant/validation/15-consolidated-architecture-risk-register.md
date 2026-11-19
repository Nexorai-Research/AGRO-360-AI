# 15 Consolidated Architecture Risk Register

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

Existing registers are **cross-referenced, not duplicated**: baseline AR-R01..20, product PR-01..08, architecture XR-01..20, module MR-01..15, security TH-01..38 and SI-01..11, contracts IR-01..15 and KC-01..15, and decision lists. Themes are rolled up with the highest severity among their members and point to the member IDs.

| ID    | Theme                                                            | Severity | Member items                                                                 |
| ----- | ---------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------- |
| RR-01 | Chat write approval enforcement undefined                        | HIGH     | VF-01, VF-02, VF-04, KC-01, KC-02, TH-04, TH-32, XR-02, IR-01, IR-02, AR-R03 |
| RR-02 | External processing terms undecided                              | HIGH     | VF-03, SI-01, SI-02, KC-14, TH-14, TH-15, XR-16, AR-R06                      |
| RR-03 | Prompt injection and tool abuse                                  | HIGH     | TH-26, TH-27, TH-28, TH-30, XR-04, AR-R04, PR-02                             |
| RR-04 | Isolation of new stores and caches                               | HIGH     | TH-10, TH-33, TH-35, XR-06, XR-08, AR-R07, PR-06, ADR-AR-14                  |
| RR-05 | Hallucination and unsafe advice                                  | HIGH     | TH-37, TH-29, XR-10 (arch numbering), PR-01, AR-R10, AR-R13                  |
| RR-06 | Stale or broad authorization                                     | MEDIUM   | TH-23, TH-24, SI-11, VF-10, XR-19, AR-R05                                    |
| RR-07 | Audit integrity and retention                                    | MEDIUM   | TH-06, SI-04, XR-18                                                          |
| RR-08 | Idempotency and duplicate execution                              | MEDIUM   | TH-31, VF-11, KC-12                                                          |
| RR-09 | Event coupling and consumers                                     | MEDIUM   | VF-05, KC-05, KC-03, KC-04, KC-08                                            |
| RR-10 | Contract vocabulary and ownership drift                          | MEDIUM   | VF-06, VF-07, VF-23, KC-15, XR-11, MR-03                                     |
| RR-11 | Multi-instance limits and cost                                   | MEDIUM   | TH-19, SI-05, VF-12, XR-10, AR-R09                                           |
| RR-12 | Missing owner read ports and inherited SQL coupling              | MEDIUM   | KC-06, KC-11, MD-04, XR-13, MR-08                                            |
| RR-13 | Voice quality and misrecognition                                 | MEDIUM   | TH-07, XR-07, AR-R12, VF-08                                                  |
| RR-14 | Ownership and decision backlog                                   | MEDIUM   | MD-01, MD-05, PD-01, MR-09, MR-07                                            |
| RR-15 | Testing gaps (performance, accessibility, per-contract criteria) | MEDIUM   | VF-08, VF-09, AR-R11                                                         |
| RR-16 | Documentation drift and approval inference                       | LOW      | VF-14 to VF-19, AR-R15, XR-20                                                |

## Counts

- Validation findings: 23 (CRITICAL 0, HIGH 3, MEDIUM 9, LOW 7, INFORMATIONAL 4).
- Threats: 38 (inherent 7 Critical, 20 High, 11 Medium; residual after mitigation 0 Critical, 0 High). Residual ratings assume implementation, which has not happened.
- Cross-referenced open items from earlier phases: 23 listed in `16` section 2.

## Critical and High

**CRITICAL: none.** Reason: no finding stops the foundation from being used to begin non-write work; the write-path items are HIGH and are implementation blockers for that path only.

**HIGH:** VF-01 The enforcement point for server-side approval of chat writes is undefined under owner decision option A; VF-02 `ai; VF-03 No approver, terms or residency decision exists for the external reasoning service; speech and vision processor terms are also unknown.
