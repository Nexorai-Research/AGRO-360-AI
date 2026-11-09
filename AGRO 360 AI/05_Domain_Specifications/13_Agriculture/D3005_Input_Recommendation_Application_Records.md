# D3005 — Input Recommendation & Application Records

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored control design. **No recommendation logic or dosage values are defined here.** Safety-critical; requires agronomist and compliance sign-off. Not approved. |
| Owner / reviewers | Agronomy lead (owner); Compliance owner, Qualified agronomist, AI lead, Legal |
| Sources | D3003, D3004, D3103, D3301; UC-254–256, 340, 208–211, 334, UC-G09 |
| Depends on | D3003; D3004; product master; compliance review |
| Required before | R6–R7 |

## 1. Purpose
Govern how crop-input suggestions (fertilizer, seed, plant protection) are produced, presented, confirmed and recorded so each use is traceable and bounded by label and regulatory constraints.

## 2. Recommendation record
Fields: farmer/plot/crop cycle, situation (symptoms, stage, soil/weather context), suggested products (SKU), rationale with citations to published knowledge items (D3003), constraints applied (label, licence, restrictions, pre-harvest interval notes), alternatives, risk tier, generated-by (rule/AI/human) with versions, reviewer, status (DRAFT → REVIEWED → PRESENTED → ACCEPTED/DECLINED → APPLIED), timestamps.

## 3. Rules
1. **Source of dosage and usage is only the registered label/knowledge item**; the system does not compute or invent doses. Where no applicable published item exists, output is "no recommendation — consult expert".
2. Regulated or restricted products are never suggested to users lacking eligibility; sale still passes the compliance gate (D2706 §7).
3. Photo-based pest/disease identification (UC-254) returns candidates with confidence and a recommendation to confirm with an expert; it never auto-confirms a diagnosis.
4. Human confirmation: tier T2 content (product suggestions that influence a sale or use) needs staff confirmation before showing to a farmer unless the item is in a pre-approved template; T3 (regulated actions) always needs an authorised person.
5. Substitution suggestions (UC-334) check active ingredient equivalence, crop registration and label constraints before showing.
6. Application records capture product, batch, quantity, area, date, method, applicator and observed conditions, linking stock issue/sale (D3002, D3006) for traceability and recall.
7. Safety information (PPE, hazards, pre-harvest interval, storage, disposal) from the label record is shown with every product suggestion.
8. Every record is immutable once PRESENTED; later changes are new versions.

## 4. Monitoring and feedback
Outcome capture (accepted, applied, farmer feedback), incorrect-advice report path with priority triage, periodic expert audit of a sample, metrics on declines and escalations; trigger to suspend a rule or template (kill switch, D3307).

## 5. API and events
POST /agri/recommendations, :review|present|accept|decline; POST /agri/applications; events RecommendationPresented, ApplicationRecorded, AdviceIncidentRaised.

## 6. Security and privacy
Permissions agri.advice.create/review/present; farmer-facing views only after review; personal data minimised in prompts; audit of who presented what.

## 7. Tests
No recommendation without applicable published source; restricted-product gating; confirmation requirement; label-constraint conflicts block; substitution checks; immutability after presentation; recall linkage from application records; kill-switch effect.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3005-OD-01 | Which recommendation types are launched, and who may present them | Product + Agronomy lead |
| D3005-OD-02 | Pre-approved template list | Agronomy lead + Compliance |
| D3005-OD-03 | Liability and disclaimer text | Legal |
| D3005-OD-04 | Expert audit sampling rate | Agronomy lead |

## 9. Acceptance criteria
- AC-D3005-01: System cannot show a dose or usage not present in an approved source.
- AC-D3005-02: All recommendations carry source citations, versions and reviewer.
- AC-D3005-03: Reviewer records decision; safety reviewer sign-off required before any farmer-facing release.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Control design authored |
