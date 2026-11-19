# 16 Release Roadmap

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

Releases express priority and dependency, **not dates**. The approved roadmap is not in the repository (PD-01); map these releases to it when supplied.

| Release | Intent                                                                                                                                                             | FR count |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| MVP     | Core assistant: harden what exists, ground answers in system data, make writes safe, voice with read-back, privacy notice                                          | 80       |
| R1      | Memory and history (opt-in), knowledge answers, document/image flows, proactive notices, drafts from chat, admin views                                             | 50       |
| R2      | Wake phrase, business-context memory, shelf/crop/document classification, pending-purchase notices, summaries                                                      | 7        |
| ADV     | 3D appearance, camera preview                                                                                                                                      | 2        |
| FUT     | AR experience, voice notes, real outbound messaging by assistant                                                                                                   | 2        |
| OOS     | Autonomous execution of high-impact actions; posting, supplier payments, payroll, tax filing by assistant; cross-tenant learning; replacing the existing assistant | -        |

## Dependencies between releases

| Release | Depends on                                                      | Blocked by                                                                                 |
| ------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| MVP     | Existing assistant, governance, context engine, action registry | PD-09 remainder (approver and terms, SI-01); PD-05, PD-06, PD-08, PD-11 decided 2026-11-18 |
| R1      | MVP accepted                                                    | PD-07 (history, memory), PD-14 (knowledge), PD-16 (proactive channels), PD-15 (interest)   |
| R2      | R1                                                              | PD-19 (wake phrase), PO/GRN aggregate read port                                            |
| ADV     | MVP                                                             | PD-20; must never delay MVP or R1                                                          |
| FUT     | R2                                                              | messaging needs a real provider                                                            |

## Feature dependencies

Proactive notices need the in-application notice surface and permission-scoped audiences. Drafts from chat need server-side approval from the MVP. Memory needs history policy. Knowledge answers need approved content and owners. Document flows need the existing document analyses to be reachable and the injection rules (FR-MMD-06). Hands-free needs the voice notice and a visible indicator.

## Boundary rule

Advanced visual and AR capabilities (FR-VIS-07..09) never block the core experience: they are ADV or FUT and the core has no dependency on them.
