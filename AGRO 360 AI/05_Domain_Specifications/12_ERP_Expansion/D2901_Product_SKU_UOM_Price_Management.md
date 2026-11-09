# D2901 — Product, SKU, UOM & Price Management

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for catalogue/product review. Not approved. |
| Owner / reviewers | Catalogue owner (owner); Inventory lead, Finance owner, Tax advisor, Compliance owner |
| Sources | D2701, D2702, D2706; UC-046–065, 288–290, 316–322; D3103 |
| Depends on | Phase 2.7 accepted; D2701–D2702 |
| Required before | R1 (core), R5 (tiers, bundles, attributes) |

## 1. Scope
Product categories, product and SKU master, variants and pack sizes, units of measure and conversions, brand/manufacturer, HSN/tax class, technical attributes (fertilizer grade, seed variety, pesticide ingredient), batch/expiry settings, barcodes, price lists (base, branch, tier, customer), bundles/kits, import/export, change history.

## 2. Model rules
1. Product = marketing definition; SKU = sellable/stockable unit (product + pack + UOM). Each pack size is its own SKU. SKU code unique per tenant; never reused.
2. Base UOM is fixed once the SKU has a movement. Other units (box, carton, kg, bag) are defined through versioned conversions with factor > 0; conversions are directional pairs and checked for cycles/inconsistency.
3. Quantity precision is per UOM (e.g., kg 3 decimals, bag 0); the system rejects quantities more precise than the UOM allows.
4. Flags per SKU: batch_tracked, expiry_tracked, regulated (class), serial_tracked (optional), sellable, purchasable, active.
5. Category tree (parent/child) with attribute sets inherited by type: fertilizer (grade N-P-K, form, nutrient content), seed (crop, variety, germination %, lot), pesticide (active ingredient, concentration, toxicity class, registration number), equipment (model, warranty). Attribute definitions are data, not code.
6. Edit with history: every change stores who/when/before-after; changes to tax class, base UOM, tracking flags after first transaction are blocked or require controlled migration.
7. Archive instead of delete; archived SKUs remain on history and cannot be newly transacted.
8. Barcodes: multiple per SKU (EAN/UPC/internal); uniqueness across tenant; generation and label printing templates; internal barcode range reserved.

## 3. Price management
- Price list = scope (base/branch/tier/customer) + effective dates + lines (SKU, price, min qty). Publishing needs permission; changes above a threshold need approval; prices are effective-dated, never overwritten.
- Resolution order is in D2706 §4; the winning list and version are stored on every sale line.
- MRP and selling price are separate fields; selling above MRP is blocked where law requires (rule configured by the compliance/tax owner).
- Cost visibility: cost and margin only with `inventory.value.view` / `reports.margin`.
- Bulk update: preview diff, validation, approval, effective date, rollback by publishing the prior version.
- Bundles: components with quantities and price allocation rule; stock moves per component (D2705).

## 4. Import / export
Template-based CSV/Excel import with row-level validation report, dry run, idempotent re-run key, duplicate detection (code, barcode, normalised name+pack); export respects permissions; large jobs run asynchronously (Doc 24).

## 5. API and events
POST /catalogue/products, /skus, /uom-conversions, /price-lists; POST /catalogue/price-lists/{id}:publish; GET /catalogue/skus?q=; events: ProductCreated, ProductChanged, PriceListPublished, ProductArchived (payload ids and changed fields).

## 6. Security and audit
Permissions: catalogue.manage, pricing.manage, pricing.approve, inventory.value.view. Audit on all master changes, price publications and imports.

## 7. Tests
UOM conversion round-trips and precision; immutability of base UOM after movement; barcode uniqueness; price precedence and effective dating; bulk import errors and idempotency; bundle expansion; permission masking of cost; tenant isolation.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2901-OD-01 | Attribute sets per product type and required fields | Catalogue + Compliance |
| D2901-OD-02 | MRP enforcement rule by jurisdiction | Tax advisor |
| D2901-OD-03 | Serial tracking scope | Product |
| D2901-OD-04 | Approval thresholds for price publication | Finance |

## 9. Acceptance criteria
- AC-D2901-01: All model rules in §2 enforced by constraints/tests.
- AC-D2901-02: Price lists are effective-dated and auditable.
- AC-D2901-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
