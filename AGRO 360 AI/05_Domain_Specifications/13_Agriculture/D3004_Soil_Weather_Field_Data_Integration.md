# D3004 — Soil, Weather & Field Data Integration

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored integration design. Providers not selected; licensing unverified. Not approved. |
| Owner / reviewers | Integration lead (owner); Agronomy lead, Data architect, Legal |
| Sources | D3001, D3401, D3405; UC-257, 340; features SRC-101–110, 204 |
| Depends on | D3001; integration platform |
| Required before | R6 |

## 1. Scope
Ingesting weather (observed, forecast), soil test results, rainfall, satellite/remote-sensing indices, and device/sensor field data; normalising units; quality flags; geospatial scoping; use in alerts, advisory context and demand modelling.

## 2. Data categories
| Category | Examples | Source types |
|---|---|---|
| Weather observed | rainfall, temperature, humidity, wind | Public/commercial APIs, local stations |
| Weather forecast | multi-day forecast, alerts | Commercial/official feeds |
| Soil | lab test reports (pH, EC, N-P-K, organic carbon), soil type | Lab reports (upload/OCR/manual), government datasets |
| Remote sensing | vegetation indices | Satellite data providers |
| Field sensors | soil moisture, temperature | IoT gateway (D3405) |

## 3. Canonical model
Observation: source_id, variable (controlled vocabulary), value, unit (canonical), observed_at (UTC), valid_from/to (forecast), location (point or area id at village/zone precision), quality (OK/ESTIMATED/SUSPECT/MISSING), provenance (provider, request id, licence tag), ingested_at. Soil report: farm/plot link, lab, sample date, parameters with units and method, document ref, reviewer. Units converted at ingestion with the original value kept.

## 4. Rules
1. Each provider connects through the connector framework (D3401): capability manifest, credentials by reference, rate limits, retries, health.
2. Licence tag on every record states permitted use (internal analytics only, display to farmers, redistribution); the application enforces it.
3. Location precision follows privacy rules (D3001): village/zone for farmer-facing and analytics; plot-level only inside permitted scope.
4. Missing/late/contradictory data is represented explicitly (quality flags), never interpolated silently; derived values (e.g., growing degree days) record method and inputs.
5. Soil reports entered manually require a second look for values outside plausible ranges (range tables owned by agronomy lead).
6. Data is context for humans and advisory models; it does not trigger actions automatically except alerts to staff.

## 5. Alerts
Rule-based alerts (heavy rain, heat, frost, dry spell) per region and crop stage, thresholds from published knowledge items (D3003); delivered via notifications (D3403) with consent; each alert shows source, time and confidence; dismissal feedback captured.

## 6. API and events
GET /agri/observations?area=&variable=&from=&to=; POST /agri/soil-reports; events ObservationIngested, SoilReportAdded, WeatherAlertRaised.

## 7. Operations
Backfill and replay with idempotent keys; provider outage handling (stale indicator); cost monitoring per provider; retention of raw vs normalised data; metrics for freshness and completeness.

## 8. Security
Provider keys in vault; tenant-level opt-in per data source; no personal data sent to providers beyond coordinates at configured precision.

## 9. Tests
Unit conversions; quality flag logic; licence enforcement on display/export; idempotent ingestion; stale-data indicators; alert threshold rules; precision masking; provider failure simulation.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3004-OD-01 | Provider selection and licences | Product + Legal |
| D3004-OD-02 | Geospatial precision policy | Privacy |
| D3004-OD-03 | Alert thresholds ownership | Agronomy lead |
| D3004-OD-04 | Soil report ingestion by OCR vs manual | Product |

## 11. Acceptance criteria
- AC-D3004-01: Every record carries provenance and licence tag.
- AC-D3004-02: Missing/suspect data is never silently filled.
- AC-D3004-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
