# ADR 0006 - M04 Product Catalogue & Pricing (UC-046..065)

Status: **PROPOSED - implementation decisions awaiting owner approval.** Refines D2901, D3103, D3104 and the refined UC spec M04 V1.1. Design record, not an approval. Items marked PROPOSED are not stated by the source and are recorded as open decisions.

## Decisions

1. **The product row stays `catalogue.sku`.** Inventory, sales and finance already reference it; one SKU is one sellable/stockable pack (D2901 rule 1). Variants are SKUs in a `product_group`. The old `active` flag became a generated column of the new status (ACTIVE/INACTIVE/ARCHIVED).
2. **Ports instead of imports (DAG M04 -> M03 only).** Stock facts (`SkuActivityProbe`: any movement, stock by branch) are implemented by M05; the plan allowance (`limit.skus`) by M01 through `SkuLimitGate`. Both are injected at the composition root.
3. **Prices and tax mappings are append-only and effective-dated.** The price on a date is the latest row effective on or before it; no back-dating, no overwriting. Tax rates are never stored on the product: it holds an HSN and/or a tax category, resolved through M03 by document date.
4. **Price resolution (deterministic):** customer list, then customer-category list, then the default selling price. Ties: latest effective_from, latest publish, code. A price above the MRP of an MRP-controlled item is capped at the MRP and flagged. Published lists never change; a change is a new revision that closes the previous one the day before.
5. **Freeze after first movement.** Base unit and batch/expiry tracking cannot change once the SKU has a stock movement (D2901 rule 6; stricter than UC-055, which only blocks turning tracking off with stock) - M04-OD-05.
6. **Regulated type uses PESTICIDE** (not "Insecticide") so it maps 1:1 to the M03 licence category.
7. **Interim ingredient ban list** is franchise-owned (`catalogue.ingredient.banned`) until M11 owns the banned list (UC-211). A banned ingredient blocks ACTIVE; newly banning an ingredient lists affected active products but changes nothing silently.
8. **No hard delete.** SKUs are archived; codes are never reused (DB trigger blocks code change and delete). Categories with products are merged.
9. **Import/export are CSV only**; blank cells mean "unchanged" for existing products; formula-injection guard on export.
10. **New sub-categories inherit the parent's defaults** unless stated (PROPOSED, M04-OD-02). Default tree: batch required for seeds, fertilizers, crop protection; expiry for seeds and crop protection (PROPOSED). No HSN/GST pre-filled (M03-OD-12).
11. **Cost fields** (purchase price) are visible and writable only with `inventory.value.view`; regulated flags need `product.regulated`.

## Open decisions

| ID        | Question                                                    | Recommendation                                         |
| --------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| M04-OD-01 | MRP enforcement by jurisdiction (D2901-OD-02)               | Keep per-item `mrp_controlled`; tax advisor to confirm |
| M04-OD-02 | Category default inheritance and which categories expire    | Business owner to confirm the proposed tree            |
| M04-OD-03 | Which SKUs count against `limit.skus`                       | Everything except ARCHIVED                             |
| M04-OD-04 | Hard delete for never-used products                         | Not offered; archive covers it                         |
| M04-OD-05 | Freeze rule for tracking flags after first movement         | Keep the stricter D2901 rule                           |
| M04-OD-06 | Approval threshold for price changes (D2901-OD-04, SRC-126) | Finance to set; none enforced now                      |
| M04-OD-07 | Owner of the banned-ingredient list                         | Move to M11 when it exists                             |
| M04-OD-08 | Composition percentages: must they sum to at most 100?      | Spec checks each row only; add after domain review     |
| M04-OD-09 | Libraries for XLSX import and PDF labels; background export | Decide dependencies, then add                          |
