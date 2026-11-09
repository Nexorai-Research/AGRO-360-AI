# M04 - Product Catalogue & Pricing

| | |
|---|---|
| Database schema | `catalogue` |
| First release | R1 |
| Use cases owned | 30 |
| Features owned | 29 |
| Implementation status | R1 SLICE BUILT, NOT ACCEPTED - see agro360-ai docs/modules/M04-status.md (2026-11-03). |

## Purpose

Categories, SKUs, variants and pack sizes, UOM and conversions, brands, HSN/GST mapping, technical composition, batch/expiry settings, price lists, barcodes, regulated flags, bundles, product attributes.

## Aggregates / lifecycle

Product/SKU
Variant & PackSize
UnitOfMeasure & Conversion (versioned)
Brand/Manufacturer
PriceList & PriceRule (effective-dated)
Barcode
ProductAttributeSet (fertilizer/seed/pesticide)
Bundle

## Commands

CreateProduct, EditProduct (history kept), ArchiveProduct, ImportProducts, PublishPriceList, GenerateBarcodes

## Events

ProductCreated, ProductChanged, PriceListPublished, ProductArchived

## Queries / read models

ProductSearch, PriceFor(sku,customer,date), ProductHistory

## Depends on (public ports only)

Tax (M11) for HSN rates; Compliance (M11) for regulated flags

## Data classification

Business-confidential; cost fields permission-gated

## Key invariants

SKU identity immutable; conversion changes are versioned, never rewrite history; prices effective-dated.

## Domain documents

D2901, D3103, D3104

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
