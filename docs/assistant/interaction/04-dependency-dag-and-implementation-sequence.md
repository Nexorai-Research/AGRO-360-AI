# 04 Dependency DAG and Implementation Sequence

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

## Dependencies

| WP     | Depends on (new packages)                                                                                              | Depends on (existing packages) |
| ------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| WP-I01 | -                                                                                                                      | WP-T2b, WP-F4                  |
| WP-I02 | WP-I01                                                                                                                 | WP-T1b                         |
| WP-I03 | WP-I01, WP-I17                                                                                                         | WP-T6a                         |
| WP-I04 | -                                                                                                                      | WP-T1a                         |
| WP-I05 | -                                                                                                                      | WP-T11a                        |
| WP-I06 | WP-I03, WP-I05                                                                                                         | WP-T6a, WP-T6c                 |
| WP-I07 | WP-I01                                                                                                                 | WP-F4, WP-T4                   |
| WP-I08 | WP-I03                                                                                                                 | WP-T6a, WP-T2b                 |
| WP-I09 | WP-I03                                                                                                                 | WP-F5                          |
| WP-I10 | WP-I07                                                                                                                 | WP-T1c, WP-F4, WP-F2           |
| WP-I11 | WP-I01                                                                                                                 | WP-T12a, WP-T1b                |
| WP-I12 | WP-I01, WP-I17                                                                                                         | WP-T3a, WP-T3d, WP-T6c, WP-T3b |
| WP-I13 | WP-I03                                                                                                                 | WP-T6b, WP-T12b, WP-T10a       |
| WP-I14 | WP-I03, WP-I04                                                                                                         | WP-T10b, WP-T14a               |
| WP-I15 | -                                                                                                                      | WP-T11a, WP-T6a, WP-F0         |
| WP-I16 | WP-I02, WP-I03, WP-I04, WP-I05, WP-I06, WP-I07, WP-I08, WP-I09, WP-I10, WP-I11, WP-I12, WP-I13, WP-I14, WP-I15, WP-I17 | WP-T14b, WP-T14c               |
| WP-I17 | -                                                                                                                      | WP-T6c, WP-T3a                 |

Validation: all dependencies resolve, there is no cycle, and no package depends on a later wave (checked by the script recorded in `13`).

## Waived predecessors (owner decision OA-03, Prompt 11F)

WP-T6a and WP-F4 are not prerequisites for WP-I17. The waiver applies to WP-I17 only; WP-T6c keeps them, and no other dependency is changed. WP-I17 precedes WP-I12, WP-I03 and WP-I16 (they list it as a predecessor).

## Waves

**Wave 1: independent foundations**: WP-I01, WP-I02, WP-I04, WP-I05, WP-I15, WP-I17

**Wave 2: voice lifecycle and safety**: WP-I03, WP-I08, WP-I09, WP-I11, WP-I12, WP-I13

**Wave 3: continuity, context and quality**: WP-I06, WP-I07, WP-I10, WP-I14

**Wave 4: integration and release gate**: WP-I16

## Sequence rules

1. A package whose status is BLOCKED BY OWNER DECISION is planned and its tests are specified, but its connected behaviour is not built until the decision is approved in writing.
2. D-I03 is approved (30 minutes). WP-F4 and its tests stay as they are and unconnected until the owner explicitly authorises WP-I07; WP-I10 hints follow WP-I07; the WP-I10 context-bundle part stays blocked by PD-12.
3. D-I01 is approved. WP-I12 may implement the control table now: reads, navigation and drafts automatic; every write confirmed; financial, approval and irreversible actions explicitly confirmed. The execute path with server-side approval, replay protection by single-use approval and verified outcome depends on WP-T3b (VF-01, VF-02, VF-04); until it exists class C stays confirmation-card-only as today. Draft tools (WP-T13b) are catalogued only after the draft rule is checked for each.
4. D-I04 is approved: the browser-native capability is the baseline. WP-I06 measurement may start with it; any new processor, provider abstraction or server-side audio path needs separate owner approval and a change request. Disclosure wording (WP-I13) and any capability that depends on unverified browser or vendor terms (hands-free, wake phrase, per-language voice claims) wait for verification items V3 to V6.
5. No durations are given: effort estimates need the measurements of WP-I15 and an owner decision on staffing.

6. WP-I17 (tap-only confirmation remediation) is authorised as the highest-priority corrective package (OA-01). It corrects a verified safety gap in the existing assistant, has no new-package predecessors, and WP-I03, WP-I12 and WP-I16 build on it. Its source remediation is GATED: it may start only after ACR-010 has the independent Security Lead's approval (`14`). Preparing ACR-010 and investigating production exposure can proceed now.
7. No new write tool (WP-T13c, WP-T3b chat execution), hands-free mode or wake phrase is started before WP-I17 is done.

## Critical path

WP-I17 first; WP-I01, then WP-I03, then WP-I06 and WP-I08 (voice quality); WP-I04 (D-I02 approved) on explicit instruction; WP-I07 on explicit authorisation (D-I03 approved); WP-I16 last.
