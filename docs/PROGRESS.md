# AGRO 360 AI - implementation progress

> **Generated** by `npm run docs:progress` from the module trackers in `docs/modules/`. Do not edit by hand: change the tracker (or an ADR / the conformance register) and regenerate. A test fails if this file is stale.

Nothing here is ACCEPTED: acceptance needs named owner approval (Execution Governance step 6). DONE = implemented and covered by automated tests; BLOCKED = needs another module or an owner decision.

## Modules at a glance

| Module | Use cases | Done | Partial | Pending | Blocked | Tracker |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| M01 Platform & Franchise Management | 24 | 8 | 6 | 6 | 4 | [M01-status.md](modules/M01-status.md) |
| M02 Identity, Access & Security | 19 | 11 | 8 | 0 | 0 | [M02-status.md](modules/M02-status.md) |
| M03 Organisation & Configuration | 10 | 5 | 5 | 0 | 0 | [M03-status.md](modules/M03-status.md) |
| M04 Product Catalogue & Pricing | 30 | 8 | 8 | 14 | 0 | [M04-status.md](modules/M04-status.md) |
| M05 Inventory, Batch & Warehouse | 42 | 6 | 11 | 24 | 1 | [M05-status.md](modules/M05-status.md) |
| M06 Procurement & Suppliers | 28 | 9 | 9 | 10 | 0 | [M06-status.md](modules/M06-status.md) |
| M07 Sales, POS & Billing | 30 | 7 | 11 | 10 | 2 | [M07-status.md](modules/M07-status.md) |
| M08 Customer | 35 | 26 | 9 | 0 | 0 | [M08-status.md](modules/M08-status.md) |
| M09 Credit & Collections | 15 | 13 | 2 | 0 | 0 | [M09-status.md](modules/M09-status.md) |
| M10 Accounting & Finance | 44 | 31 | 12 | 1 | 0 | [M10-status.md](modules/M10-status.md) |
| M11 Compliance & Tax | 26 | 4 | 22 | 0 | 0 | [M11-status.md](modules/M11-status.md) |
| M12 Workforce & Payroll | 10 | 0 | 10 | 0 | 0 | [M12-status.md](modules/M12-status.md) |
| M13 Reports & Analytics | 20 | 0 | 13 | 4 | 3 | [M13-status.md](modules/M13-status.md) |
| **Tracked so far** | **333** | **128** | **126** | **69** | **10** | |

Modules without a tracker yet (not started): M14, M15, M16. The full scope is in `06_Modules/README.md` of the documentation pack (445 use cases).

## M01 Platform & Franchise Management

**Completed (8):** UC-001 Create franchise; UC-002 Franchise id and code; UC-005 List / search; UC-007 Edit profile; UC-010 Plans; UC-011 Assign plan + overrides; UC-018 Audit viewer; UC-422 Tenant feature entitlements

**Pending / partial / blocked (16):**

- **UC-003 Auto-provision defaults** - PARTIAL: Orchestration, leasing, resume and readiness gate done. M02 (identity.defaults) and M03 (org.defaults) provisioners now registered by default and tested; M04 and M10 (default chart of accounts, D2708) provisioners now registered;...
- **UC-004 Admin user + invite** - PARTIAL: FranchiseCreated + the M02 worker create the IdP account and send the Keycloak invite (verified live for ordinary users). Delivery via M14 channels (SMS) and invite expiry (M02-OD-09) pending
- **UC-006 Detail and health** - PARTIAL: Profile, plan, entitlements, provisioning, audit done; usage figures unavailable (same reason)
- **UC-008 Suspend / reactivate** - PARTIAL: API gate + events done. IdP session revocation on FranchiseSuspended now done (M02 consumer, tested). Job skipping (M16) pending (CR-022); read-only mode not decided
- **UC-009 Terminate with export** - PENDING: Needs UC-019 export and retention decisions (M01-OD-15)
- **UC-012 Enforce usage limits** - PARTIAL: assertWithinLimit + recordUsage (atomic, concurrency-tested). Callers not wired (no business endpoints yet) and counting rules open (M01-OD-07)
- **UC-013 Platform users** - BLOCKED: Needs M02/Keycloak 2FA and break-glass decision (M01-OD-08)
- **UC-014 Support access** - PENDING: Not started
- **UC-015 Global master data** - BLOCKED: Needs governance of GST rates / crop / restricted-ingredient lists (M01-OD-10) and tax review
- **UC-016 Product template catalog** - PENDING: Depends on M04 and UC-015
- **UC-017 Announcements** - PENDING: Not started
- **UC-019 Full data export** - PENDING: Not started
- **UC-020 Subscription billing records** - BLOCKED: Currency, tax, proration, gateway are commercial/tax decisions
- **UC-421 Subscription and contract billing** - BLOCKED: As UC-020
- **UC-423 Usage metering** - PARTIAL: Idempotent monthly metering for the 3 per-month limits done. Counting of stock-type metrics (storage, devices) and feeding platform views pending
- **UC-424 White-label branding** - PENDING: Not started

## M02 Identity, Access & Security

**Completed (11):** UC-021 Login with franchise code; UC-022 Logout / revocation; UC-023 Refresh rotation; UC-027 Franchise users; UC-028 Custom roles; UC-031 Sessions / devices; UC-032 Brute-force lockout; UC-035 Tenant isolation; UC-398 Device registration / revocation; UC-399 Device permissions; UC-403 Security incident workflow

**Pending / partial / blocked (8):**

- **UC-024 Forgot / reset password** - PARTIAL (PARTIAL / BLOCKED): Keycloak e-mail reset works (SMTP to Mailpit in dev). SMS OTP needs M14 channels; 3 requests/hour policy not configurable in Keycloak without a custom authenticator
- **UC-025 Password policy** - PARTIAL: Per-franchise policy stored with source floors (8 chars, letters+numbers, last 3), GET/PUT /settings/security. Applying it inside Keycloak per franchise is not possible in one realm (policy is realm-wide) - needs a custom authent...
- **UC-026 TOTP 2FA** - PARTIAL: Admin MFA reset (audited, reason, sessions revoked) and per-role requirement stored. Enrolment/challenge is Keycloak; mandating MFA per franchise role needs the same custom authenticator
- **UC-029 Permission matrix** - PARTIAL: Catalogue (5 identity codes), licence-aware matrix, server enforcement, default-deny on every route. Other modules' codes arrive with their modules
- **UC-030 Branch scoping** - PARTIAL: Directory scope resolved and fail-closed; assertBranchAllowed primitive tested. Applied to every M03 endpoint (branches, warehouses, licences, number series) and tested over HTTP; M05 inventory endpoints now apply it on every rea...
- **UC-033 Profile / preferences** - PARTIAL: GET/PUT /me/preferences (language en/hi/mr with English fallback, date format, theme, printer, default branch, display name). Photo upload pending storage decision M02-OD-14
- **UC-034 Approval limits** - PARTIAL: Role limits, maker-checker approvals done. Inventory adjustments now apply the stock_adjustment_value limit to the approver (M05, passed in by the API); sales/purchase must still call requestApproval/getEffectiveLimit; expiry/esc...
- **UC-404 Session / device anomaly monitoring** - PARTIAL: Event ingestion + two rules (many failures from several addresses; token reuse). No automatic feed from Keycloak events yet (needs the Keycloak event listener); AI-based anomaly scoring belongs to M15

## M03 Organisation & Configuration

**Completed (5):** UC-038 Branch management; UC-039 Warehouse management; UC-040 Financial year setup and locking; UC-042 Document number series; UC-044 Payment modes

**Pending / partial / blocked (5):**

- **UC-036 Franchise company profile** - PARTIAL: GET/PUT /settings/company: PAN/GSTIN/IFSC validation, GSTIN must embed PAN and state, optimistic lock, history for "new documents only", audit names fields never values. Logo upload pending storage decision (M03-OD-03); "logo app...
- **UC-037 Agro licence register** - PARTIAL: Register per branch, status chips derived in SQL, categories, checkLicenceForSale / assertLicenceAllowsSale ports with audited override. Scan upload pending storage; "expired licence blocks the invoice" and "licence numbers print...
- **UC-041 Tax configuration (GST)** - PARTIAL: Effective-dated append-only rates, HSN mapping (longest prefix), composition flag, rounding, taxRateOn / resolveHsnTax. No GST slab is pre-filled (M03-OD-12); the tax engine that consumes it is M11
- **UC-043 Print template settings** - PARTIAL: Per-type paper (A4/A5/80 mm/58 mm) and field toggles, mandatory-field rule, escaped sample-data preview. Real document PDF endpoint and QR generation need M07; non-hideable list is PROPOSED (M03-OD-06)
- **UC-045 General business policies** - PARTIAL: Typed settings with defaults, validation, audit, costing method scheduled at FY start. Business rules must read them (getSetting): negative stock (M05), edit window (M07), etc. Several defaults are PROPOSED (M03-OD-07)

## M04 Product Catalogue & Pricing

**Completed (8):** UC-046 Product category hierarchy; UC-047 Create product (SKU); UC-048 Edit product with change history; UC-049 Deactivate or archive product; UC-050 Brand and manufacturer master; UC-051 Units of measure and conversions; UC-052 Product variants and pack sizes; UC-054 Technical composition and grade

**Pending / partial / blocked (22):**

- **UC-053 HSN and GST mapping** - PARTIAL: Effective-dated HSN/tax category per product, HSN-library check or explicit confirm, bulk update by category/HSN/products with dry run, missing-HSN report, taxFor(sku, date) port. Sales tax is still 0: needs the tax engine (M11)...
- **UC-055 Batch and lot tracking settings** - PARTIAL: Flags with category defaults; stock receipts refuse a missing batch (BATCH_REQUIRED). The M06 receipt refuses a missing batch (GRN_BATCH_REQUIRED) and a clashing expiry for a batch number (BATCH_EXPIRY_CONFLICT); batch numbers ar...
- **UC-056 Expiry and shelf-life rules** - PARTIAL: Expiry flag, shelf life, computeExpiry, receipts refuse a batch without expiry (EXPIRY_REQUIRED), expired batches not issued (M05). The M06 receipt computes the expiry from the manufacturing date and shelf life and refuses a past...
- **UC-057 Pricing and price lists** - PARTIAL: Draft/publish/revise/end lists, fixed or percent lines, MRP check, deterministic priceFor (customer > category > default) returning list and revision. Sale now resolves the price when a line has no typed price (customer > categor...
- **UC-058 Branch-specific pricing** - PENDING: Not in this slice; priceFor has room for a branch level
- **UC-059 Barcode generation and label printing** - PARTIAL: Internal EAN-13 (2-prefix range), manufacturer barcodes validated, unique per franchise, lookup by barcode, label data + SVG symbol and browser print sheet. Server PDF and batch/expiry labels pending (library decision M04-OD-09)
- **UC-060 Product images and documents** - PENDING: Needs the storage decision (M02-OD-14)
- **UC-061 Bulk product import** - PARTIAL: CSV template, validate with row/column errors, commit all-or-nothing or row-wise, report, create/update by code. CSV only (no XLSX); DB-state errors (HSN library, duplicates, SKU limit) appear at commit
- **UC-062 Bulk product export** - PARTIAL: Same columns as import, filter-aware, cost only with permission, formula-injection guard, export then re-import = unchanged. Synchronous up to 10,000 rows; background job pending
- **UC-063 Regulated and restricted product flags** - PARTIAL: Regulated type (FERTILIZER/PESTICIDE/SEED/NONE), flags, banned/sale-blocked. Sales refuses non-sellable products and checks the M03 licence for the regulated type. Sale requires farmerRef (stored on the invoice) when a product ne...
- **UC-064 Subsidized fertilizer configuration** - PENDING: Not in this slice
- **UC-065 Crop-product mapping** - PENDING: Not in this slice
- **UC-288 Customer-specific price lists** - PENDING: Needs M08; assignments already support customer ids
- **UC-289 Wholesale and retail price tiers** - PENDING: Not in this slice
- **UC-290 Product bundles and kits** - PENDING: Not in this slice
- **UC-318 Fertilizer grade and nutrient attributes** - PENDING: Grade/NPK columns exist; data-driven attribute sets pending (D2901-OD-01)
- **UC-319 Seed variety and crop attributes** - PENDING: Crop/variety columns exist; attribute sets pending
- **UC-320 Pesticide active ingredient and classification** - PENDING: Ingredients exist; toxicity class and registration pending
- **UC-321 Safety Data Sheet records** - PENDING: Needs storage decision
- **UC-322 Product label and instruction versioning** - PENDING: Not in this slice
- **UC-334 Product substitution compatibility constraints** - PENDING: Not in this slice
- **UC-G03 Competitor price capture and comparison** - PENDING: Draft use case, not approved

## M05 Inventory, Batch & Warehouse

**Completed (6):** UC-066 Opening Stock Entry; UC-067 Stock Ledger (Movement Journal); UC-071 Intra-Branch Warehouse Transfer; UC-075 Reorder Levels; UC-084 Item Movement History; UC-090 Inventory to Accounts Reconciliation

**Pending / partial / blocked (36):**

- **UC-068 Stock Inquiry by Branch, Warehouse, Batch** - PARTIAL: GET /inventory/stock: on hand, reserved, available, batch + expiry, value only with inventory.value.view, branch scope in SQL. In-transit is always 0 until inter-branch transfers (UC-072); the POS quick-stock popup belongs to M07
- **UC-069 FEFO Batch Selection** - PARTIAL: One allocator (expiry first, expired/blocked skipped, split across batches) used by sales, transfers, write-offs; batch picker API GET /inventory/batches; manual later batch needs reason + permission when inventory.fefo_enforced...
- **UC-070 Stock Adjustment with Approval** - PARTIAL: Create / submit / approve / reject / cancel; reason mandatory; approver differs from creator and must be within their own limit; movements + journal on approval; decrease beyond available refused. Photo pending storage (CR-40); a...
- **UC-072 Inter-Branch Stock Transfer** - PENDING: Refused with INTER_BRANCH_NOT_SUPPORTED. Needs in-transit warehouse, dispatch / receive / discrepancy flow, e-way bill (M11) M11 builds no e-way bill (needs a GSP provider), so inter-branch transfer stays pending.
- **UC-073 Physical Stock Count** - PENDING: Not started
- **UC-074 Count Variance Approval and Posting** - PENDING: Not started
- **UC-076 Low Stock Alerts** - PARTIAL: One open alert per product and branch (DB unique index), opens in the sale / receipt transaction, closes itself, GET /alerts?type=LOW_STOCK, event LowStockRaised. Delivery channels (M14), hourly scheduler (M16), one-click Create...
- **UC-077 Near-Expiry Alerts** - PARTIAL: Window from inventory.near_expiry_days (default 60), zero-stock batches ignored, value at risk from batch cost, suggested actions, event BatchNearExpiry. Scheduler / delivery pending (CR-37)
- **UC-078 Expired Stock Quarantine** - PARTIAL: Job marks expired batches; block, release (admin permission), extension request approved by a different user; expired stock moves to quarantine and is written off with a GL loss; expired batches are never sold. Document upload pe...
- **UC-079 Stock Valuation** - PARTIAL: GET /inventory/valuation?asOn= at weighted average from the ledger (any past date), by product or warehouse, COGS stamped on invoice lines. FIFO layers and landed cost (UC-107) pending; the reconciliation to the GL (UC-090) is bu...
- **UC-080 Damaged and Return-to-Vendor Stock** - PARTIAL: Move to the damaged warehouse with a reason; write-off with Dr 5020 / Cr 1200; damaged stock is not sellable and not available. Over-limit write-off must go through an adjustment. Return to vendor now exists as the M06 purchase r...
- **UC-081 Negative Stock Prevention** - PARTIAL: Strict mode is enforced by an atomic guard plus a database CHECK, with the available quantity in the error; parallel race test. The allow-negative mode with a daily report is not built (CR-36, M05-OD-06)
- **UC-082 Stock Reservation** - PENDING: reserved already reduces availability, but no reservation documents or expiry exist
- **UC-083 Serial Number Tracking** - PENDING: Not started
- **UC-085 Slow-Moving and Dead Stock Analysis** - PENDING: Not started
- **UC-086 Stock Aging Report** - PENDING: Not started (batches already carry a received date)
- **UC-087 Goods in Transit Tracking** - PENDING: Needs UC-072
- **UC-088 Stock Freeze During Audit** - PENDING: Not started
- **UC-089 Barcode Scanning in Stock Operations** - PENDING: M04 holds barcodes and GET /products/by-barcode; stock screens do not scan yet
- **UC-299 Stock Reservation and Allocation** - PENDING: See UC-082
- **UC-300 In-Transit Stock Management** - PENDING: See UC-072 / UC-087
- **UC-302 Reorder Point Calculation** - PARTIAL: GET /inventory/reorder-suggestion: demand per day from SALE_ISSUE x (lead time + safety days), a suggestion only (M05-OD-04). Supplier lead times (M06) and seasonality (M15) pending
- **UC-303 Safety Stock Policy Management** - PENDING: Not started
- **UC-304 Economic Order Quantity and Lot Sizing** - PENDING: Not started
- **UC-306 Inventory Valuation Method Configuration** - PARTIAL: M03 stores the method with an effective date (UC-045); valuation reads it and states plainly when FIFO is selected but not built (CR-35)
- **UC-307 Negative-Stock Policy Management** - BLOCKED: Needs the owner's decision on classes and period (D2705-OD-04 / M05-OD-06); stock stays blocked until then (CR-36)
- **UC-308 Stock Movement Genealogy** - PENDING: Not started (movements already carry source document and reversal link)
- **UC-309 Inventory Ageing Buckets** - PENDING: Not started
- **UC-310 Stock Discrepancy Investigation** - PENDING: Integrity check exists (GET /inventory/integrity); the investigation workflow does not
- **UC-312 Reservation Expiry Management** - PENDING: See UC-082
- **UC-313 Stock Transfer Approval Matrix** - PENDING: Not started (D2902-OD-01 thresholds undecided)
- **UC-314 Warehouse Capacity Management** - PENDING: Not started
- **UC-315 Cycle-Count Scheduling** - PENDING: Not started
- **UC-G06 Loading and Unloading Record** - PENDING: Draft use case, not approved
- **UC-G17 RFID Tag Tracking for Warehouse Items** - PENDING: Draft use case, not approved
- **UC-G19 IoT Temperature and Humidity Monitoring** - PENDING: Draft use case, not approved

## M06 Procurement & Suppliers

**Completed (9):** UC-091 Supplier Master; UC-095 Create Purchase Order; UC-096 PO Approval by Value; UC-098 Goods Receipt Note (GRN); UC-099 Partial Receipt and Backorders; UC-101 Purchase Bill Entry with 3-Way Match; UC-102 Direct Purchase Without PO; UC-108 Purchase Price History; UC-297 PO-GRN-Invoice Three-Way Matching

**Pending / partial / blocked (19):**

- **UC-092 Supplier Contacts and Bank Details** - PARTIAL: Contacts; bank accounts with IFSC check, masked number (purchase.supplier.bank.view unmasks), PENDING until a different user verifies (DB CHECK), only a VERIFIED account can be paid, add / verify / retire audited. The notificatio...
- **UC-093 Purchase Requisition** - PENDING: Not in this slice (low-stock alert -> requisition needs M05 UC-076 hook)
- **UC-094 Requisition Approval** - PENDING: Not in this slice
- **UC-097 Send PO to Supplier** - PARTIAL: Only approved orders; send log (channel, status, who, when) shown on the order; APPROVED -> SENT. No PDF is generated and email / WhatsApp are only QUEUED: delivery needs M14 and the PDF library decision (M06-OD-11, CR-42/43)
- **UC-100 Quality Check and Rejection at Receipt** - PARTIAL: Received = accepted + rejected + damaged (DB CHECK), reasons, only accepted goes to sellable stock, rejected / damaged go to a non-sellable warehouse at zero cost. Printable rejection note and the discrepancy workflow (D2704 sect...
- **UC-103 Purchase Return and Debit Note** - PARTIAL: Against a posted bill line, capped at billed - returned, stock out at batch cost (M05), numbered debit note (series DEBIT_NOTE) reducing payable and input GST. One-step only; printable document and the D2802 lifecycle are pending...
- **UC-104 Supplier Payments** - PARTIAL: Voucher posts to the payment mode's ledger, FIFO or named allocation, cannot exceed outstanding, advance kept and allocated later, bank must be verified, bill status PAID / PART_PAID. TDS deduction (UC-206) is M11 (M06-OD-09) M11...
- **UC-105 Supplier Ledger and Outstanding** - PARTIAL: Ledger from M10 party sub-ledger (opening, bills, returns, payments, running balance) equals the books; ageing buckets from the due date with unallocated advances beside. PDF / Excel export pending (CR-42)
- **UC-106 Company Schemes and Claims Tracking** - PENDING: Not in this slice (free quantity on a receipt is supported; slabs and claims are not)
- **UC-107 Landed Cost Allocation** - PENDING: Not in this slice; needs M05 costing decision (CR-35)
- **UC-109 Supplier Performance Rating** - PENDING: Not in this slice
- **UC-110 Purchase Register** - PARTIAL: Posted bills and debit notes with CGST / SGST / IGST split, filters, status; totals equal the input-tax and stock ledgers (test); CSV export is formula-injection safe. Excel export pending (CR-42)
- **UC-296 Goods Receipt Note (GRN) Management** - PARTIAL: As UC-098; discrepancy items (short, excess, wrong item, batch mismatch) and photo evidence are pending (D2704-OD-04, CR-40)
- **UC-298 Supplier Return Settlement** - PARTIAL: The debit note reduces the payable. Supplier credit-note receipt, price difference on settlement and replacement tracking are pending (D2802)
- **UC-301 Supplier Lead-Time History** - PENDING: Lead time is stored per supplier (stated); observed lead time from order -> receipt is not computed
- **UC-305 Landed-Cost Allocation** - PENDING: Same as UC-107
- **UC-311 Shortage and Damage Claims** - PENDING: Rejected / damaged quantities are recorded on the receipt; claims, ageing and write-off are not
- **UC-G04 Supplier Quotation Request (RFQ) and Quote** - PENDING: Draft use case, not approved
- **UC-G05 Quotation Comparison and Award** - PENDING: Draft use case, not approved

## M07 Sales, POS & Billing

**Completed (7):** UC-111 POS Billing Screen; UC-112 Customer Selection and Quick Add at POS; UC-116 Split and Multi-Mode Payment; UC-118 GST Tax Invoice Generation; UC-121 Hold and Resume Bill; UC-131 Shift and Cash Drawer Open and Close; UC-139 Sales Register and Day Book

**Pending / partial / blocked (23):**

- **UC-113 Batch Auto-Selection at POS** - PARTIAL: FEFO allocation (M05) is automatic, expired / quarantined batches are never sold, a line splits over batches and shows batch + expiry on the invoice. Manual batch override and the near-expiry warning are not built (needs an M05 a...
- **UC-114 Discounts Within Limits** - PARTIAL: Line discount (percent or amount) and bill discount (shared over the lines by value, exact to the paisa) checked against the role limits line_discount_pct / bill_discount_pct (M02); no limit configured = no discount (fail closed,...
- **UC-115 Promotional Schemes and Offers** - PENDING: Not in this slice
- **UC-117 Credit Sale with Limit Check** - PARTIAL: Limit, hold and active status checked under a per-customer lock (parallel bills cannot both pass); due date from the customer terms (Net N days / fixed date) or the franchise default days; receivable registered; over the limit re...
- **UC-119 Bill of Supply and Mixed Taxability** - PARTIAL: Composition dealer (no tax can be charged) or an invoice whose lines are all exempt / nil / non-GST gets a BILL_OF_SUPPLY from its own series. Mixed invoices follow one approach only: a single tax invoice with zero tax on the exe...
- **UC-120 Print and Share Invoice** - PARTIAL: Print-ready HTML (A4 or 80 mm) with GST split, HSN, batch / expiry and amount in words; a reprint is marked DUPLICATE COPY (print log); share link with a hashed, expiring token (30 days) that opens exactly one invoice. No PDF (no...
- **UC-122 Quotation (Estimate)** - PENDING: Not in this slice
- **UC-123 Sales Order and Seasonal Booking** - PENDING: Not in this slice (needs M05 reservation UC-082)
- **UC-124 Advance Receipt Against Booking** - PENDING: Not in this slice; an on-account receipt (M09 UC-164) is kept as an advance but is not tied to an order
- **UC-125 Convert Quotation or Order to Invoice** - PENDING: Needs UC-122 / UC-123. The invoice already stores source_type / source_id
- **UC-126 Delivery Challan and Delivery Tracking** - PENDING: Not in this slice (invoice carries vehicle and transporter text only)
- **UC-127 Sales Return and Credit Note** - PARTIAL: Against a finalized invoice: quantity <= sold - returned; revenue and tax reversed at the original line values (exact slices; returns add up to the invoice to the paisa); stock back to the sold batch at original cost, expired bat...
- **UC-128 Invoice Cancellation** - PARTIAL: Mandatory reason; stock back at cost, all journals reversed by new journals (today, or the invoice date when cancel_on_original_date and the period is open), receivable closed, number kept as CANCELLED, no delete ever (database t...
- **UC-129 Regulated Product Sale Validation** - PARTIAL: M11 assertSaleCompliance before stock moves: sellable / not banned (M04), valid branch licence per regulated category (M03; Franchise Admin override only when the policy allows, with a reason), farmer ID reference, crop / target...
- **UC-130 Subsidized Fertilizer Sale Record** - PENDING: Needs the subsidized-product configuration (M04 UC-064). Only the farmer reference exists (UC-063)
- **UC-132 Day-End Closing** - PARTIAL: Summary by tender, returns, cancellations, discounts, credit sales and shift differences; open shifts block it; one closed day per branch and date; an invoice dated on a closed day needs pos.dayend.override. The summary now shows...
- **UC-133 Price Override With Approval** - PARTIAL: A typed price that differs from the resolved one needs sales.price.override, never above MRP (existing rule), a cut beyond price_override_pct needs .unlimited; the line records that it was overridden. Approval queue and "subsidiz...
- **UC-134 Loyalty Points Earning** - PENDING: Not in this slice
- **UC-135 Loyalty Points Redemption** - PENDING: Not in this slice
- **UC-136 Wholesale and Dealer (B2B) Sale** - PARTIAL: wholesale: true needs sales.wholesale and a customer with a valid GSTIN (B2B_GSTIN_REQUIRED); buyer GSTIN and place of supply on the invoice, IGST for another state; the dealer price list applies through the customer category (M0...
- **UC-137 E-Invoice (IRN) Generation** - BLOCKED: Needs the GSP / IRP provider, franchise credentials storage and the commercial decision; not started
- **UC-138 E-Way Bill Generation** - BLOCKED: Needs the GSP provider and thresholds; not started
- **UC-140 Rule-Based Cross-Sell Suggestions at POS** - PENDING: Needs the crop-product map (M04 UC-065)

## M08 Customer

**Completed (26):** UC-141 Farmer and Customer Registration; UC-142 Farm Profile; UC-143 Seasonal Crop Plan; UC-144 Customer Categories; UC-147 Consent Management; UC-148 Customer Purchase History; UC-149 Interaction and Field Visit Log; UC-150 Customer Complaints and Feedback; UC-151 Complaint Resolution Workflow; UC-152 Farmer Groups and FPOs; UC-153 Bulk Customer Import; UC-154 Duplicate Detection and Merge; UC-156 Rule-Based Customer Segmentation; UC-157 Village and Territory Master; UC-158 Field Officer Assignment; UC-160 Customer Data Deletion and Anonymization; UC-336 Households and Contacts; UC-337 Multiple Plots per Farm; UC-338 Multiple Farms per Farmer; UC-339 Crop Cycle History; UC-340 Crop Input Application History; UC-341 Seasonal Purchase Plan; UC-343 Expert Consultation Booking; UC-347 Communication Preferences; UC-350 Segments and Retention Cohorts; UC-G01 Local Agricultural Event Calendar

**Pending / partial / blocked (9):**

- **UC-145 Customer 360 View** - PARTIAL: Land, current crops, purchases by season, credit and aging, complaints, interactions, service cases, follow-ups, applications, bookings, household, loyalty, consents. No open orders and no AI insights (not built).
- **UC-146 Customer KYC Documents** - PARTIAL: AES-256-GCM encrypted in the database (needs KYC_ENCRYPTION_KEY, else 503), number masked, every view and refused view logged, expiry shown. Object storage (M02-OD-14) is still open: files live in the DB.
- **UC-155 Greetings and Occasion Messages** - PARTIAL: Rules, daily job, consent and preference checks, quiet hours, weekly cap, de-duplication, message log. No SMS / WhatsApp gateway is connected, so messages stay QUEUED and are never marked sent. Needs the M14 provider.
- **UC-159 Customer Self-Service Portal** - PARTIAL: Mobile OTP (HMAC, five tries, rate limited), session bound to one customer of one franchise, invoices, ledger, outstanding, loyalty, crops, UPI pay link. Needs COMMS_SECRET; code is returned only with PORTAL_DEV_OTP. Web page por...
- **UC-342 Agronomist Service Cases** - PARTIAL: Cases with advice that must name its source, earlier advice shown first. No knowledge base, so no suggested advice.
- **UC-344 Complaint SLA and Trends** - PARTIAL: SLA by severity, breach escalation, trends by category, severity, month and batch. The default SLA hours are an assumption until the owner confirms (UC-344-OD-01). The sweep runs on a timer when CRM_SCHEDULE_MINUTES is set (apps/...
- **UC-345 Loyalty Tiers** - PARTIAL: Tier ladder rules, grace period, a customer sees why, append-only points ledger, tier migration report, and purchase points added by the recompute (1 point per 100 rupees of spend, gross of returns, once; the rate is an assumptio...
- **UC-346 Consent Registry** - PARTIAL: See UC-147. The seeded wording is a DRAFT marked as such and needs legal review (UC-346-OD-01).
- **UC-348 Farmer Groups, FPOs, Co-operatives** - PARTIAL: See UC-152. Allocation of a group invoice to members is open (UC-348-OD-01).

## M09 Credit & Collections

**Completed (13):** UC-161 Credit Limit Setup; UC-162 Credit Terms and Harvest-Linked Due Dates; UC-163 Overdue Interest; UC-164 Receive Customer Payment; UC-165 Payment Allocation; UC-167 Receivables Aging Report; UC-169 Collection Follow-Up Tasks; UC-170 Promise-to-Pay Tracking; UC-171 Cheque Management; UC-172 Credit Hold on Overdue; UC-173 Bad Debt Write-Off; UC-174 Guarantor Records; UC-175 Settlement Discount

**Pending / partial / blocked (2):**

- **UC-166 Customer Ledger and Statement** - PARTIAL: Ledger from the M10 party sub-ledger with opening and running balance (equals receivables less advances, tested). Statement as printable HTML in English, Hindi or Marathi with the document number of each line, secure share link (...
- **UC-168 Automated Collection Reminders** - PARTIAL: Rules (days before / on / after the due date, SMS or WhatsApp, text in three languages with placeholders), the daily job queues one message per rule and open item through M14 (service consent, 9 PM to 8 AM moves the send time, a...

## M10 Accounting & Finance

**Completed (31):** UC-176 Chart of Accounts; UC-182 Manual Journal Voucher; UC-184 Contra Voucher; UC-185 Expense Management; UC-186 Bank Account Management; UC-187 Bank Reconciliation; UC-188 Cash Book and Bank Book; UC-189 Day Book; UC-191 Profit and Loss Statement; UC-192 Balance Sheet; UC-193 General Ledger Report; UC-194 Cost Centres (Branch Accounting); UC-195 Period Locking; UC-197 Reversal of Finalized Documents; UC-198 Petty Cash; UC-199 Branch-Wise Profit and Loss; UC-351 Double-Entry Journal Engine; UC-352 Chart of Accounts Management; UC-353 General Ledger Inquiry; UC-354 Journal Voucher Management; UC-355 Accounts Receivable and Payable Ageing; UC-358 Bank Statement Import; UC-359 Bank Reconciliation Suggestions; UC-362 Working Capital Analysis; UC-363 Branch Financial Consolidation; UC-364 Accounting Period Close and Lock; UC-365 Immutable Financial Audit Trail; UC-366 Budget Management; UC-367 Expense Approval Workflow; UC-369 Accounting Export Mapping; UC-370 Intercompany Transaction Management

**Pending / partial / blocked (13):**

- **UC-177 Ledger Account Management** - PARTIAL: Opening balances as ONE journal (cash, bank, assets, loans, capital), the difference to 3020 Opening balance equity, trial balance nets to zero, one live opening voucher, locked once a period is closed; control accounts are refus...
- **UC-178 Auto Posting from Sales** - PARTIAL: Posting itself is built by M07 (receivable or cash / bank by tender, sales, output tax, round-off, COGS, discount; returns and cancellations reverse, now as LINKED reversals). M10 adds "Accounting entries" on every invoice, the b...
- **UC-179 Auto Posting from Purchases** - PARTIAL: GRN, bill, direct purchase and return are posted by M06. M10 adds the GRNI report (only unbilled receipts) compared with account 2100, and "Accounting entries" on receipts and bills. Landed cost (UC-107) and ineligible input tax...
- **UC-180 Auto Posting from Receipts and Payments** - PARTIAL: Customer receipts, supplier payments and the cheque bounce reversal are posted by M09 / M06 to the payment-mode ledger (now chosen from the chart). TDS payable (M11) and gateway fees (UC-271) are not built
- **UC-181 Auto Posting from Inventory Events** - PARTIAL: Adjustments, damage, expiry write-off and opening stock are posted by M05. Inter-branch transfers (UC-072) do not exist yet. The inventory-to-GL reconciliation (UC-090) is built and agrees in tests
- **UC-183 Payment and Receipt Vouchers (General)** - PARTIAL: Payment (expense accounts debited, cash / bank credited) and receipt vouchers with several items, cost centres, a bill / slip reference (required above a franchise amount), a warning for a cash payment above the franchise limit....
- **UC-190 Trial Balance** - PARTIAL: As on a date or for a period, opening / debit / credit / closing per account grouped by the standard groups, branch and cost-centre filter, zero accounts optional, unbalanced books raise an audit entry and an event (critical aler...
- **UC-196 Year-End Closing** - PARTIAL: Checks (last month open, no draft vouchers or expenses, books balance; warnings for open serious exceptions, open bank lines, earlier years), ONE closing journal on the last day moving profit or loss to 3900 Retained earnings by...
- **UC-200 Accounting Export (Tally and Generic)** - PARTIAL: Account mapping to the accountant's ledger names; journals of any period as generic CSV or Tally import XML (debits as negative deemed-positive entries, text escaped); the same period and content exports once (checksum in the log...
- **UC-356 Credit and Debit Adjustments** - PENDING: Not in this slice: an adjustment against one customer or supplier must also change their open items (M09 / M06); a manual journal never touches a party ledger
- **UC-360 Tax Liability Reconciliation** - PARTIAL: Output tax and input tax in the sales and purchase registers against accounts 2200 and 1300 for a period, with the difference and the net payable by each source; data for a qualified person, not a return. The M11 return data sets...
- **UC-361 Cash-Flow Actual and Forecast** - PARTIAL: Actual from the cash and bank books by what the money was for (a move between cash and bank nets to zero, closing equals the ledgers); 90-day forecast from receivables and supplier bills falling due and recurring expense template...
- **UC-368 Financial Exception Queue** - PARTIAL: Items EX-02 / 03 / 04 / 12 raised by the control-account checks, the books-balance check and the bank reconciliation; one open item per cause, acknowledge, resolve with a written note, closes itself when the check agrees. The che...

## M11 Compliance & Tax

**Completed (4):** UC-201 GSTR-1 Data Preparation; UC-202 GSTR-3B Summary; UC-203 HSN Summary Report; UC-204 Input Tax Credit Register

**Pending / partial / blocked (22):**

- **UC-205 Reverse Charge Handling** - PARTIAL: Reverse-charge rules as data (unregistered supplier, one supplier, one category), self-invoice series SI-, entry per bill, liability in GSTR-3B 3.1(d); the API posts Dr input tax 1300 / Cr 2250 and reverses through the linked rev...
- **UC-206 TDS and TCS Configuration** - PARTIAL: TDS / TCS sections as effective-dated append-only data (rate, higher rate without PAN, yearly threshold), running total per party and financial year, deduction on the document that crosses the threshold, report by section and par...
- **UC-207 Licence-Based Sale Enforcement** - PARTIAL: assertSaleCompliance (licence at the branch, override by policy) plus the rule evaluator with stored decisions and the override report. The evaluator is not yet called by the sale / purchase finalise path (CR-68)
- **UC-208 Pesticide Sale and Stock Register** - PARTIAL: Pesticide register per month and batch: opening, receipts, sales, closing, missing buyer / crop / pest highlighted, compared with live stock for the current month (module code). Not exposed on the API or a printable screen yet
- **UC-209 Fertilizer Stock and Sale Register** - PARTIAL: Fertilizer register built the same way; the subsidized split waits for UC-130 / UC-064 (M07 / M04)
- **UC-210 Seed Lot Register** - PARTIAL: Seed lot details (variety, producer, germination 0 to 100, test and validity dates) and the seed register; assertSeedLotValid refuses a lot past validity. Not yet called by the sale path
- **UC-211 Banned and Restricted Ingredient Management** - PARTIAL: Global and local restricted-ingredient entries (effective-dated, withdrawn never edited), impact report listing products and stock (tested); assertNoRestrictedIngredient. M04 keeps its interim banned flag and still blocks (CR-32)...
- **UC-212 Compliance Document Vault and Audit Export** - PARTIAL: Document register with expiry, legal hold, access log, alerts at the configured lead times, renewal tasks, evidence packs as a ZIP with a checksum manifest. Documents hold a reference, not a file (storage decision M03-OD-03, CR-6...
- **UC-316 Product Registration Status Management** - PARTIAL: ACTIVE / EXPIRING / EXPIRED / SUSPENDED at any date (tested), renewal, suspend with reason; assertRegistrationsValid applies only to products that have a registration. Not yet called by the sale path; no import
- **UC-317 Manufacturer and Dealer Authorisation Evidence** - PARTIAL: Authorisation per manufacturer or brand with validity, territory and document reference; warning list for a purchase order. Not yet shown at PO creation
- **UC-323 Product Recall Notice Management** - PARTIAL: Recall with scope (product / batch), amend with a note, found / on hand / sold / quarantined / returned / unresolved (tested), customers masked unless allowed, quarantine and notify actions logged, closing needs unresolved units...
- **UC-324 Supplier-to-Customer Batch Traceability** - PARTIAL: Batch trace from receipt through movements to sales and returns, customers masked by permission, reconciles to the stock movements (tested). Farm application records (M08) are not linked
- **UC-325 Product Complaint and Incident Case Management** - PARTIAL: Cases with events, triage, escalation, decision; repeated incidents on a batch raise an alert event. Links to claims are free text
- **UC-326 Product Sample and Inspection Workflow** - PARTIAL: Sample record, chain of custody, results, closing; stock deduction through a callback the API supplies. Callback not wired yet
- **UC-327 Contamination and Quarantine Handling** - PARTIAL: Quarantine case blocks the batch through M05, reason codes, release by a different person (tested), dispose with method and witness. Write-off posting callback not wired yet
- **UC-328 Regulatory Document Expiry Management** - PARTIAL: One register across documents, registrations, authorisations and branch licences with alerts and renewal tasks. No scheduled run, no delivery (M14 / M16)
- **UC-329 Jurisdiction-Specific Rule Configuration** - PARTIAL: Rule with versions, test cases that must pass, submit, approval by a different person (tested), activation by date, retire, rollback by activating the previous version; an approved version cannot be edited (trigger, tested)
- **UC-330 Restricted Transaction Validation** - PARTIAL: Evaluator stores an immutable record per decision with rule id and version; override needs permission, reason and an overridable rule (trigger forbids change or delete, tested). Not yet called by the sale / purchase finalise path
- **UC-331 Regulator Report Template Management** - PARTIAL: Templates over fixed register sources with column choice, versions, approval by a different person, generated runs frozen with a checksum, CSV. Locking after period close needs the caller to say so
- **UC-332 Product Authenticity and Provenance Evidence** - PARTIAL: Checks VERIFIED / FAILED / UNVERIFIABLE with an evidence reference; FAILED opens a quarantine case. No manufacturer service adapter
- **UC-333 Agricultural Safety Incident Reporting** - PARTIAL: Incident with counts only (no names or health details), follow-ups, external report reference, recall-considered flag, reads audited. No scheduled reminders
- **UC-335 Regulatory Compliance Evidence Pack** - PARTIAL: Pack of register files for a scope, frozen with a checksum manifest, ZIP download. Same file-storage limit as UC-212

## M12 Workforce & Payroll

**Completed (0):** none yet

**Pending / partial / blocked (10):**

- **UC-213 Employee Master** - PARTIAL: Employee with branch, designation, department, employment type, joining date, emergency contact, optional linked login; bank and ID proof encrypted and masked, salary permission needed to see them; exit with last working day swit...
- **UC-214 Attendance with Mobile Check-In** - PARTIAL: Check in and out on web or mobile, location only with the franchise setting AND the employee consent, branch geo-fence flags (never blocks), missed check-out closed and flagged, manual marking and corrections with a reason, month...
- **UC-215 Leave Management** - PARTIAL: Leave types and yearly quotas, balances, request, approve or reject by someone else, cancel, no overlapping leave, unpaid leave when the balance is short (setting), approved leave marks attendance. API and screen exist; integrati...
- **UC-216 Salary Structure** - PARTIAL: Components (earning or deduction, no statutory component pre-filled), structures with fixed, percent or formula lines read by a safe parser, effective-dated assignment per employee that keeps history and never changes past months...
- **UC-217 Monthly Payroll Processing** - PARTIAL: Run per month and branch: calculate from attendance, approved leave, structure, advance recovery and approved incentives, exceptions listed for review, adjustment with a reason, approval by a DIFFERENT person posts one journal, a...
- **UC-218 Salary Payment and Payslips** - PARTIAL: Payslip per employee visible to its owner and to payroll staff (reads logged), print view, payments recorded per payslip with partial payment, CSV bank file. No PDF and no WhatsApp delivery (no library, M14). Code and screen exis...
- **UC-219 Sales Commission and Incentives** - PARTIAL: Rules on sales or collections with an optional target, calculated from posted, non-cancelled invoices and receipts supplied by the API layer, returns reduce the figure, document list kept per figure, approval then flows into payr...
- **UC-220 Field Staff Visit Tracking** - PARTIAL: Beat plan per day, visits recorded with outcome, location only with consent, offline reference makes a re-sent visit idempotent, a visit marks the matching beat visited, planned against actual. No map view. API and screen exist;...
- **UC-221 Employee Advances and Recovery** - PARTIAL: Advance with a recovery plan, approved by a different person (posts the payout), recovered by payroll in instalments, floor on net pay, early repayment, ledger per advance. API and screen exist; integration tests are pending
- **UC-222 Staff Performance Report** - PARTIAL: Per employee for a period: invoices and sales, collections (supplied by the API layer from M07 / M09), days present, visits done against planned. Code and screen exist; end-to-end tests are pending

## M13 Reports & Analytics

**Completed (0):** none yet

**Pending / partial / blocked (20):**

- **UC-223 Franchise Owner Dashboard** - PARTIAL: Metric registry (GET /reports/metrics) and the tile rules (value, period, as-of, link, "insufficient data" vs real zero) are built. GET /api/dashboard/owner itself, season-to-date, top products / customers, and the 3-second-on-1M...
- **UC-224 Branch Manager Dashboard** - PENDING: Tile engine ready; needs GET /api/dashboard/branch (sales by hour, open shifts, pending approvals, promises due; deliveries pending needs M07 UC-126)
- **UC-225 Platform Super Admin Dashboard** - PENDING: Needs M01 usage / subscription figures and M15 AI usage and cost; platform scope only
- **UC-226 Sales Analysis Reports** - PARTIAL: Sales register (M07 UC-139) and customer-by-category exist. Group-by product / brand / village / cashier with margin, pivot and charts pending
- **UC-227 Purchase Analysis Reports** - PARTIAL: Purchase register, pending orders and GRNI exist (M06 / M10). Supplier / brand analysis and price-variance report pending. Source flags: no driving feature, needs requirement owner
- **UC-228 Inventory Reports** - PARTIAL: Stock inquiry, batch expiry, valuation, movement history, reorder and negative-stock integrity exist (M05). One /reports/inventory/{type} entry and opening / in / out / closing summary pending
- **UC-229 Product Profitability** - PENDING: Metric defined (gross_margin, product_profitability, permission reports.financial); needs invoice-line cost query. Batch-level margin needs the batch on the line
- **UC-230 Collection Efficiency** - PARTIAL: M09 collection efficiency (task outcomes) exists. The spec's money measure (collected over due, by branch / officer / village) and promise fulfilment rate pending
- **UC-231 Seasonal Comparison Report** - PARTIAL: Season engine built: configurable seasons, validation, year-wrap, same-season-across-years comparison. Per-franchise season storage and the sales query behind GET /api/reports/seasonal pending; defaults are an assumption (M13-OD-...
- **UC-232 Tax Summary Reports** - PARTIAL: HSN summary, tax reconciliation and TDS reports exist (M07 / M10); GST returns / ITC from M11. Rate-wise period summary with net payable view pending
- **UC-233 Custom Report Builder (Saved Views)** - PARTIAL: Dataset whitelist and definition validation (GET /reports/custom/datasets, POST /reports/custom/validate): no raw SQL, margin / cost fields permission-gated. Persistence, role sharing, the parameterized compiler and run pending....
- **UC-234 Scheduled Report Delivery** - BLOCKED: Needs M16 scheduled jobs and M14 e-mail / WhatsApp channels (no provider wired); recipients rule (franchise users or verified e-mails) to be built with it
- **UC-235 Report Export** - PARTIAL: CSV engine (BOM for Hindi / Marathi, quoting, formula-injection guard, row and column limits) and many report .csv routes. XLSX and PDF blocked on library decision (M07-OD-09); async large exports and the export permission pending
- **UC-236 Audit Trail Report** - PARTIAL: GET /audit franchise audit viewer exists (append-only). Before / after values, login / export / permission-change coverage and the auditor role depend on M02
- **UC-237 Expiry and Damage Loss Report** - PARTIAL: M05 write-offs, damage moves and expiry alerts exist; metric expiry_exposure defined. One loss report by product / brand / branch / period with returns recovered pending
- **UC-238 Staff Productivity Report** - PENDING: Needs draft-start time on the invoice (M07 does not store it) for average billing time; bills per hour, voids and discount per cashier can come from the register
- **UC-239 Customer Analytics Report** - PARTIAL: M08 purchase stats, segments, retention cohorts exist. New vs returning, frequency, average spend, by crop / village report pending (PII: masked per role)
- **UC-240 Cross-Branch Comparison** - PARTIAL: Branch-wise P&L (M10) exists. Sales, stock value, stock turns, receivables, expenses per branch in one view pending
- **UC-420 Multi-Entity Analytics (V2 proposed)** - BLOCKED: Proposed feature; needs the multi-entity model decision
- **UC-G08 Transportation Cost Analysis (draft)** - BLOCKED: Draft, unapproved gap-closure use case; needs the transport cost data model and an owner decision

## Architecture decisions awaiting owner approval

- [ADR 0001 — Repository layout and R0 tooling](adr/0001-repository-and-tooling.md) - no status line
- [ADR 0002 - Platform foundation before business modules](adr/0002-platform-foundation.md) - Accepted (implementation decision, R0). Refines SAD V3.0 §8.5 (outbox), §10 (identity and authorization), §13...
- [ADR 0003 - M01 Platform & Franchise Management, slice 1 (franchise core)](adr/0003-m01-platform-franchise-slice-1.md) - PROPOSED - implementation decisions awaiting owner approval (the owner chose the recommended option for items...
- [ADR 0004 - M02 Identity, Access & Security, slice 1 (directory, roles, access resolution)](adr/0004-m02-identity-access-slice-1.md) - PROPOSED - implementation decisions awaiting owner approval. Refines SAD V3.0 §6.3 (L1), §10, ADR-A2 (Keycloa...
- [ADR 0005 - M03 Organisation & Configuration (UC-036..045)](adr/0005-m03-organisation-configuration.md) - PROPOSED - implementation decisions awaiting owner approval. Refines SAD V3.0 §6.3 (L2), ADR-A9 (numbering),...
- [ADR 0006 - M04 Product Catalogue & Pricing (UC-046..065)](adr/0006-m04-product-catalogue-pricing.md) - PROPOSED - implementation decisions awaiting owner approval. Refines D2901, D3103, D3104 and the refined UC s...
- [ADR 0007 - M05 Inventory, Batch & Warehouse, R1 slice (UC-066..071, 075..079, 081, 084, 302, 306, 307)](adr/0007-m05-inventory-batch-warehouse.md) - PROPOSED - implementation decisions awaiting owner approval. Refines D2705, D2804, D2902, D2704 and the refin...
- [ADR 0008 - M06 Procurement & Suppliers, R2 slice (UC-091..092, 095..096, 098..099, 101..105, 108, 110; partly 097, 100, 107-adjacent)](adr/0008-m06-procurement-suppliers.md) - PROPOSED - implementation decisions awaiting owner approval. Refines D2703, D2704, D2802 (first step), the re...
- [ADR 0009 - M07 Sales, POS & Billing, R2 slice (with the M08 / M09 / M11 slices it depends on)](adr/0009-m07-sales-pos-billing.md) - PROPOSED - implementation decisions awaiting owner approval. Refines D2706, D2901, the refined UC specs M07 V...
- [ADR 0010 - Platform configuration (field and menu), document library and bulk-import history](adr/0010-platform-configuration-documents-bulk-history.md) - PROPOSED - implementation decisions awaiting owner approval. Design record, not an approval. Source: the "Mob...
- [ADR 0011 - M08 Customer, Farmer & Crop Planning](adr/0011-m08-customer-crm.md) - PROPOSED - implementation decisions awaiting owner approval. Design record, not an approval. Source: the M08...
- [ADR 0012 - M09 Credit & Collections](adr/0012-m09-credit-collections.md) - PROPOSED - implementation decisions awaiting owner approval. Design record, not an approval. Sources: the M09...
- [ADR 0013 - M10 Accounting & Finance (slice A: UC-176..184, 186, 188..195, 197, 199; slice B: UC-185, 187, 196, 198, 200 and the V2 use cases UC-355..370)](adr/0013-m10-accounting-finance.md) - PROPOSED - implementation decisions awaiting owner approval. Design record, not an approval. Sources: the M10...
- [ADR 0014 - M11 Compliance & Tax (slice A: UC-201..206 return data, reverse charge, TDS / TCS; slice B: UC-207..212 and the V2 use cases UC-316, 317, 323..333, 335)](adr/0014-m11-compliance-tax.md) - PROPOSED - implementation decisions awaiting owner approval. Design record, not an approval. Sources: the M11...
- [ADR 0015 - M12 Workforce & Payroll (UC-213..222: employees, attendance, leave, salary structures, payroll, payslips, payments, incentives, field visits, advances, performance)](adr/0015-m12-workforce-payroll.md) - PROPOSED - implementation decisions awaiting owner approval. Design record, not an approval. Sources: the M12...
- [ADR 0016 - M13 Reports & Analytics, slice 1](adr/0016-m13-reports-analytics.md) - proposed. Issue #51. Source: D2906 Reporting & KPI Semantic Layer, Doc 10, UC-223..240

## Conformance register: 38 open or partly mitigated of 62

- **CR-013** (Low) Single package + subpath imports instead of Bun workspaces + Turborepo - Open
- **CR-014** (Low) pg + SQL instead of Drizzle ORM - Open
- **CR-015** (Low) node:test instead of Vitest - Open
- **CR-016** (Medium) NestJS API, authn/z (OIDC), outbox relay worker, OpenAPI generation not yet implemented - Open
- **CR-017** (Medium) Tax is a stub (0); credit tender not supported; no returns/cancellation flows - Partly mitigated: GST is computed (M11 engine), credit tender and returns / credit notes / cancellation exist (ADR 0009...
- **CR-018** (Low) Audit rows carry a per-row hash but no chain - Open
- **CR-019** (Low) Fiscal-year label function uses April–March convention - Open
- **CR-020** (Medium) Costing = weighted average per batch balance row (not per SKU/warehouse across batches) - Open
- **CR-021** (Medium) M01 provisioning has no registered provisioners yet: M02 (roles), M03 (branch/warehouse/series), M10 (chart of accounts, fiscal year) must register t... - Partly mitigated: M02, M03, M04 and M10 (default chart of accounts: D2708 template plus 3020 PROPOSED) provisioners are...
- **CR-022** (Medium) Franchise lifecycle is enforced at the API gate (15 s per-instance cache); Keycloak login / refresh-token revocation (M02) and scheduled-job skipping... - Partly mitigated: M02 revokes IdP sessions on FranchiseSuspended (live-verified); job skipping (M16) pending
- **CR-023** (Low) Error codes differ from D2709: header problems use VALIDATION (422) and permission failures FORBIDDEN where D2709 lists VALIDATION_FAILED (400) / PER... - Open
- **CR-024** (Low) Platform audit has a per-row hash only (no chain); denied platform attempts (401/403) are neither audited nor logged (only the HTTP response exists);... - Open
- **CR-026** (Medium) Permission cache is per API instance (10 s); revocation on other replicas converges within the TTL; Keycloak sessions ARE revoked on deactivation by... - Open
- **CR-028** (Medium) sales derives the FY label with fyLabel() (April-March) instead of financialYearLabelFor; tax is still a stub (0) and does not read org.tax_rate - Partly mitigated: sales uses the M03 financial year, the M03 tax policies and M04 taxFor; the engine itself still needs...
- **CR-029** (High) Number-series design (ADR-A9) and the GST non-hideable print fields are PROPOSED; tax-advisor review pending - Open
- **CR-31** (Low) Customer and customer-category links of price lists carry no foreign key (M08 absent) - Partly mitigated: customers exist (M08) but the price-list assignment still carries no foreign key to customer / catego...
- **CR-39** (Low) Opening stock posts against account 3020 Opening balance equity, which is not in the D2708 template; the default chart provisioner adds it as PROPOSED - Partly mitigated: UC-177 names Opening Balance Equity as the account for the opening difference; finance still signs th...
- **CR-42** (Low) M06 has no PDF output (purchase order, debit note, ledger) and no XLSX export of the ledger or register; the register exports CSV only (formula-injec... - Open
- **CR-43** (Medium) Sending a purchase order only records the send and queues it (status QUEUED); no email / WhatsApp delivery exists, and bank-change, overdue-order and... - Open
- **CR-44** (Medium) A bill rate that differs from the order is posted to purchase price variance (5040) as D2704 section 7 says, not into inventory cost / WAC as UC-101... - Open
- **CR-45** (High) Input GST is booked in full on the bill: no reverse charge for unregistered suppliers (UC-205), no TDS on payments (UC-206), no blocked-credit / ITC... - Open Progress (M11): reverse charge, TDS and input-credit eligibility with GSTR-2B matching now exist as data and repor...
- **CR-46** (Medium) A purchase return is posted in one step; the D2802 lifecycle (approve, dispatch, acknowledge, settle), supplier claims, credit-note receipt and repla... - Open
- **CR-47** (Medium) The Purchases screens (apps/web/src/pages/purchase.js) were not exercised in a real browser; API behaviour is covered by tests - Open
- **CR-48** (Medium) The Sales screens (apps/web/src/pages/sales.js) were not exercised in a real browser; keyboard shortcuts are labelled, not bound; API behaviour is co... - Open
- **CR-49** (Medium) Invoices print as HTML (no PDF), and nothing is delivered by WhatsApp / SMS / e-mail: no PDF library is installed and M14 has no provider (messages s... - Open
- **CR-50** (Medium) Where the source says "approval" (discount over limit, price cut, late return, refund over limit, credit over limit, cash difference) M07 requires a... - Open
- **CR-51** (High) The GST engine, the place-of-supply reading and rounding rules are PROPOSED; no GSTR returns, ITC, reverse charge, TCS, cess, e-invoice or e-way bill... - Open Progress (M11): GSTR-1, GSTR-3B, ITC, reverse charge and TDS / TCS are built; cess, e-invoice and e-way bill are n...
- **CR-53** (Low) Sales reports and aging read other modules' tables in SQL joins (customer, catalogue, inventory batch) for names and filters instead of calling ports - Open
- **CR-55** (Medium) The Collections screens and the new Credit tab of the customer page (apps/web/src/pages/collections.js, customers.js) were not exercised in a real br... - Open
- **CR-56** (Low) The daily collections pass (promises, hold rules, follow-up list, interest draft, reminders) runs inside the API process under CRM_SCHEDULE_MINUTES,... - Open
- **CR-57** (Low) M10 reports export CSV only; the specification asks for Excel and PDF (trial balance, statements) and for printable vouchers; vouchers carry an attac... - Open
- **CR-58** (Medium) The Accounting screens (apps/web/src/pages/finance.js), the payment-mode ledger picker and the Entries buttons were exercised only through the API te... - Open
- **CR-59** (Medium) Posting rules are code in each module (fixed account codes); D2708 section 4 asks for effective-dated, versioned rows in finance.posting_rule with ma... - Open
- **CR-60** (Low) Reversals made before migration 0026 (sales cancellations, cheque bounces) have no reverses_id link: journals are immutable so they cannot be back-fi... - Open
- **CR-61** (Medium) Control-account differences (receivables 1100, payables 2010, GRNI 2100, stock 1200) are shown by GET /finance/reconciliation but no exception item i... - Open
- **CR-62** (Medium) The exception checks (control accounts, books balance) run when a person asks, not on a schedule; the bank reconciliation raises EX-12 only when some... - Open
- **CR-63** (Medium) The Tally XML and the generic CSV export were verified by tests of their structure, not by importing into a real Tally - Open
- **CR-64** (Low) A closed financial year cannot be reopened (M03 locks a year for good); the specification asks for reopening by reversing the closing entries - Open

## How to keep this current

1. When a use case moves, edit its row in `docs/modules/Mxx-status.md` (status + what exists / what remains). Add `Mxx-status.md` for a new module (same table shape).
2. Record design choices in a new `docs/adr/` file and gaps in `docs/architecture/conformance-register.md`.
3. Run `npm run docs:progress` (regenerates this file). `npm run verify` fails if you forget.
