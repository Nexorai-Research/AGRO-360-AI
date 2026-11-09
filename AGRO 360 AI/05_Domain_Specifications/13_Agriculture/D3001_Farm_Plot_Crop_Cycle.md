# D3001 — Farm, Plot & Crop Cycle

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for agronomy/product review. Crop and season reference data must come from qualified sources. Not approved. |
| Owner / reviewers | Agriculture domain owner (owner); Product owner, Privacy owner, Data architect |
| Sources | D2904; UC-142–143, 157, 336–341; features SRC-054, 101–105 |
| Depends on | Platform/org model; CRM (D2904); geography policy |
| Required before | R6 |

## 1. Scope
Farm and plot (land parcel) registry per farmer, acreage and ownership/tenancy, crop master and varieties, seasons, crop cycles (sowing → harvest), crop plans and seasonal purchase plans, village/territory linkage, farm-level geography (optional).

## 2. Model
| Entity | Key fields | Notes |
|---|---|---|
| Farm | customer_id, name, village/territory, total area + unit, ownership (owned/leased/shared) | A farmer may have several |
| Plot (land parcel) | farm_id, survey/khasra-style identifier (optional), area, unit, soil type (optional), irrigation (optional), geo (optional) | Identifiers encrypted/masked |
| Crop / Variety | crop master (platform + tenant additions), variety, duration, season suitability | Reference data, effective-dated, source recorded |
| Season | name (e.g., Kharif/Rabi/Zaid), start/end dates per region | Region-specific definitions |
| CropCycle | plot_id, crop, variety, season, sowing_date, expected_harvest, actual_harvest, status (PLANNED, SOWN, GROWING, HARVESTED, ABANDONED) | History kept |
| CropPlan | farmer, season, planned crops/area, expected input needs | Feeds seasonal purchase plan and demand estimates |
Units: acre/hectare/guntha etc. are UOM conversions stored with factors; area stored in a canonical unit plus original entry.

## 3. Rules
1. Plot area sum cannot exceed farm area; overlapping crop cycles on the same plot and period are flagged (intercropping allowed by flag).
2. Crop cycle status moves forward only; corrections create history entries. Growth-stage tracking (UC-105/339) records stage and date; stage names come from the crop master, not free text.
3. Geography is optional; if captured it is personal data: precision limited (village centroid by default), consent recorded, never shown outside permitted roles; aggregation only for analytics (UC-G11/G12 minimum cohort).
4. Crop plans are advisory planning inputs for demand and purchase planning, not commitments.
5. Reference data (crops, seasons, stage definitions) has an owner and review date; unreviewed entries are marked.

## 4. Views and reports
Farmer farm list, crop calendar per farmer/village, acreage by crop/village/season, sowing progress, upcoming input needs by village (feeds D2903 and UC-G11).

## 5. API and events
POST /agri/farms, /plots, /crop-cycles, /crop-plans; GET /agri/crop-calendar?village=&season=; events FarmRegistered, CropCycleStarted, CropCycleHarvested, CropPlanUpdated.

## 6. Security and privacy
Permissions agri.farm.view/manage; field officers limited to assigned territories; land identifiers masked; consent for location; export controls; retention in D3105.

## 7. Tests
Area and overlap validation; status transitions; unit conversions; territory scoping; masking; plan-to-demand feed; tenant isolation; consent for geo fields.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3001-OD-01 | Crop and season reference data source and reviewer | Domain expert |
| D3001-OD-02 | Land identifier formats by state | Product + Legal |
| D3001-OD-03 | Geo precision and consent text | Privacy |
| D3001-OD-04 | Intercropping support | Product |

## 9. Acceptance criteria
- AC-D3001-01: Reference data has recorded source and reviewer.
- AC-D3001-02: Land identifiers and geo are masked/consent-gated in tests.
- AC-D3001-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
