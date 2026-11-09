# D3003 — Agronomy Advisory & Knowledge Base

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored governance and structure only. **No agronomic recommendations are written here.** Content must come from qualified agronomists and licensed sources. Not approved. |
| Owner / reviewers | Agronomy lead (owner); Qualified agronomist(s), Compliance owner, AI lead, Legal |
| Sources | D3001, D3301, D3304, D3103; UC-254–256, 343; features SRC-234–236 |
| Depends on | D3001; data governance; domain experts |
| Required before | R6–R7 (any advisory release) |

## 1. Purpose
Define how agronomic knowledge is created, reviewed, versioned, applied and withdrawn, so advice shown to staff and farmers is traceable to an accountable expert and applicable to the farmer's crop, stage and region.

## 2. Knowledge item model
| Field | Meaning |
|---|---|
| id, version, status | DRAFT → IN_REVIEW → PUBLISHED → RETIRED |
| type | crop guide, stage practice, pest/disease note, nutrient guidance, product usage note, safety note |
| applicability | crop(s), variety, growth stage, region/state/agro-climatic zone, season, soil (optional) |
| content | structured text with language variants (English/Hindi/Marathi) |
| source & provenance | publisher, document, licence/permission, date, URL or file ref |
| author, reviewer(s) | named, qualified (credential recorded), review date, next review due |
| restrictions | prerequisites, contraindications, label constraints reference, "consult expert" triggers |
| change log | what changed and why |

## 3. Rules
1. Publication requires an expert reviewer other than the author; unreviewed items cannot be shown to farmers.
2. Applicability is mandatory; an item without crop/stage/region cannot be used by the assistant or recommendation engine.
3. Items expire: past `next review due` they are hidden until re-reviewed.
4. Product-specific usage content must align with the registered label information (D3103, UC-322); conflicts block publication.
5. Pesticide and other regulated-product guidance is not generated or paraphrased by AI; AI may retrieve and quote published items with citation (D3304).
6. Safety notes (PPE, pre-harvest interval, re-entry, storage, disposal) are displayed whenever the related product is recommended or sold.
7. Withdrawal: retired items are removed from retrieval immediately; affected recommendations are listed for review.
8. Licensing: external sources are used only with verified permission; attribution preserved.

## 4. Workflows
Create/import → classify applicability → expert review → publish → monitor feedback (UC-382, farmer queries) → periodic review → retire. Farmer query escalation (UC-236/342/343): question → knowledge lookup → if no published answer, route to expert with SLA; answer can become a draft item.

## 5. Roles
Agronomist (author/reviewer), Content editor (formatting/translation), Compliance reviewer (regulated content), Product owner (scope). Platform provides a global library (UC-015 pattern); tenants may add local items under the same review rule.

## 6. API and events
GET /agri/knowledge?crop=&stage=&region=; POST /agri/knowledge, :submit|publish|retire; events KnowledgeItemPublished/Retired. Access by role; farmer-facing views show only PUBLISHED items.

## 7. Quality and monitoring
Feedback on usefulness, incorrect-advice reports with priority handling, review SLA metrics, coverage map (crop × stage × region), duplicate/conflict detection.

## 8. Tests
Publication gate (author ≠ reviewer); applicability enforcement; expiry hiding; retirement propagation; language variants; conflict with label data blocks publish; retrieval returns only published and applicable items; tenant isolation for tenant-added items.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3003-OD-01 | Source of expert content and licensing | Product + Legal |
| D3003-OD-02 | Reviewer qualifications and engagement model | Agronomy lead |
| D3003-OD-03 | Review cadence per item type | Agronomy lead |
| D3003-OD-04 | Liability and disclaimer wording | Legal |

## 10. Acceptance criteria
- AC-D3003-01: No item reaches farmers without an accountable qualified reviewer.
- AC-D3003-02: Applicability and expiry are enforced in code.
- AC-D3003-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Governance and structure authored |
