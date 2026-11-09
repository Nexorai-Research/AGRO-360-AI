# D3405 — External Agriculture Data & IoT

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored adapter design. Providers, licences and protocols are open. Not approved. |
| Owner / reviewers | Integration lead (owner); Agronomy lead, Legal, Data architect, Security owner |
| Sources | D3004, D3401, D3404; UC-257, UC-G11, G12, G19, 412, 419; features SRC-101–110, 204, 257 |
| Depends on | D3004; D3401 |
| Required before | Agriculture integrations (R6–R8) |

## 1. Scope
Adapters for weather, soil, satellite/remote sensing, market price feeds, manufacturer/product catalogues, and IoT sensor gateways; licensing and provenance control; storage and use rules.

## 2. Adapter families
| Family | Examples | Canonical output |
|---|---|---|
| Weather | observed, forecast, alerts | `Observation`, `ForecastPoint`, `WeatherAlert` (D3004) |
| Soil | lab report imports, public datasets | `SoilReport` |
| Remote sensing | vegetation indices by area/date | `AreaIndex` |
| Market prices | commodity/mandi price feeds | `MarketPrice(commodity, market, date, price, unit)` |
| Manufacturer/product | product registrations, label data, catalogue feeds | staged `ProductDraft` (never auto-applied) |
| IoT | soil moisture, temperature/humidity, tank levels | `SensorReadingReceived` |

## 3. Licensing and provenance
Per source: licence terms, allowed uses (internal analytics, display to users, redistribution, derivative models), attribution, cost model, rate limits, data-retention limits, geographic scope. Each record keeps provenance (provider, endpoint/version, request id, retrieved_at, licence tag). The application checks the licence tag before displaying, exporting or using data in a model; unverified sources are blocked.

## 4. Ingestion rules
Pull (scheduled, incremental with cursors) and push (webhooks, MQTT/HTTP gateways) supported; idempotent keys; validation and unit normalisation; quality flags; late and duplicate handling; backfill with rate budget; raw payload kept for a limited time; normalised data retained per policy; area precision limited by privacy rules.

## 5. IoT gateway
Devices register to a tenant/zone with per-device credentials; protocols MQTT/HTTP(S) via a gateway service; message schema versioning; time sync and sequence numbers; throttling and quotas; offline buffering at gateway; firmware/version inventory; alert on silent sensors; time-series storage partitioned PostgreSQL first (ADR-B1) with retention/downsampling.

## 6. Product catalogue feeds
Inbound feeds from manufacturers/suppliers are validated, matched to SKUs (barcode, code, name), shown as proposed changes with diffs and approved by the catalogue owner; regulated attributes require compliance review (D3103); price feeds create draft price changes only.

## 7. Security and privacy
Provider keys in vault; tenant opt-in per source; no personal data sent to providers beyond coordinates at configured precision; sensor device authentication; network isolation of gateway; abuse limits; audit of source configuration.

## 8. Operations
Freshness/completeness dashboards, cost per provider/tenant, provider SLA tracking, failover to alternate provider where licensed, graceful display of stale data ("last updated …").

## 9. Tests
Idempotent ingestion; unit conversion; licence enforcement in display/export; outage handling; IoT replay/duplicate; spoofed device rejection; large backfill; precision masking; feed diff approval flow.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3405-OD-01 | Providers per family and licensing | Product + Legal |
| D3405-OD-02 | IoT protocol and gateway choice (ADR-B3) | Architect |
| D3405-OD-03 | Time-series storage and retention (ADR-B1) | Architect + Data |
| D3405-OD-04 | Market price data rights | Legal |

## 11. Acceptance criteria
- AC-D3405-01: Every ingested record has provenance and licence tag; blocked uses are enforced.
- AC-D3405-02: Adapters pass certification (D3401).
- AC-D3405-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
