# 12 Executive Implementation Roadmap

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

No dates or effort numbers are given: they need the measurements and an owner decision on capacity.

| Wave | Packages                                                       | What it delivers                                                                                                 | Gate                                                                                                                           |
| ---- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1    | WP-I17 first, then WP-I01, I02, I04, I05, I15 (D-I02 approved) | Shared interaction model, hardened typed experience, Hinglish rules and evaluation harness                       | Existing suites unchanged                                                                                                      |
| 2    | WP-I03, I08, I09, I11, I12, I13                                | Explicit voice lifecycle, interruption, failure fallback, accessibility, control table (D-I01 approved), consent | Wording approval for consent; WP-T3b for the class C execute path                                                              |
| 3    | WP-I06, I07, I10, I14                                          | Recognition and speech quality, continuity, context, observability                                               | D-I06, D-I08, PD-12, verification V3 to V6 for consent wording and hands-free; WP-I07 needs an explicit start (D-I03 approved) |
| 4    | WP-I16                                                         | Integrated verification and release record                                                                       | G1 to G13                                                                                                                      |

## What the owner must decide first (shortest path)

0. Done in direction: WP-I17 authorised as highest priority, sequencing exception for WP-T6a and WP-F4 approved, the existing `haan karo` test expectation to be replaced (OA-01 to OA-08). Remaining: independent Security Lead review and approval of ACR-010 (`14`) opens WP-I17 implementation; incident triage P1 to P4 runs in parallel.
1. D-I02 is approved: WP-I04 (register, fallback, tests) and WP-I05 can start on an explicit instruction.
2. D-I08 device matrix (D-I03 is approved: 30 minutes).
3. D-I06, D-I07, D-I09 as the measurements arrive; D-I04 is approved as a baseline and its verification items V3 to V6 are documentary and OPEN.

## What stays unchanged

Frozen baseline v1.1.0, the foundation code, WP-F4 (unconnected), the decisions already recorded.
