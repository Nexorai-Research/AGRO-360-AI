# AGRO 360 AI - implementation progress

> **Generated** by `npm run docs:progress` from the module trackers in `docs/modules/`. Do not edit by hand: change the tracker (or an ADR / the conformance register) and regenerate. A test fails if this file is stale.

Nothing here is ACCEPTED: acceptance needs named owner approval (Execution Governance step 6). DONE = implemented and covered by automated tests; BLOCKED = needs another module or an owner decision.

## Modules at a glance

| Module | Use cases | Done | Partial | Pending | Blocked | Tracker |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| M01 Platform & Franchise Management | 24 | 8 | 6 | 6 | 4 | [M01-status.md](modules/M01-status.md) |
| M02 Identity, Access & Security | 19 | 11 | 8 | 0 | 0 | [M02-status.md](modules/M02-status.md) |
| M03 Organisation & Configuration | 10 | 4 | 6 | 0 | 0 | [M03-status.md](modules/M03-status.md) |
| M04 Product Catalogue & Pricing | 29 | 8 | 8 | 13 | 0 | [M04-status.md](modules/M04-status.md) |
| M05 Inventory, Batch & Warehouse | 39 | 5 | 11 | 22 | 1 | [M05-status.md](modules/M05-status.md) |
| M06 Procurement & Suppliers | 26 | 9 | 9 | 8 | 0 | [M06-status.md](modules/M06-status.md) |
| M07 Sales, POS & Billing | 30 | 7 | 11 | 10 | 2 | [M07-status.md](modules/M07-status.md) |
| M08 Customer | 34 | 23 | 11 | 0 | 0 | [M08-status.md](modules/M08-status.md) |
| M09 Credit & Collections | 15 | 2 | 5 | 8 | 0 | [M09-status.md](modules/M09-status.md) |
| M11 Compliance & Tax | 12 | 0 | 2 | 10 | 0 | [M11-status.md](modules/M11-status.md) |
| **Tracked so far** | **238** | **77** | **77** | **77** | **7** | |

Modules without a tracker yet (not started): M10, M12, M13, M14, M15, M16. The full scope is in `06_Modules/README.md` of the documentation pack (445 use cases).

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

**Completed (4):** UC-038 Branch management; UC-039 Warehouse management; UC-040 Financial year setup and locking; UC-042 Document number series

**Pending / partial / blocked (6):**

- **UC-036 Franchise company profile** - PARTIAL: GET/PUT /settings/company: PAN/GSTIN/IFSC validation, GSTIN must embed PAN and state, optimistic lock, history for "new documents only", audit names fields never values. Logo upload pending storage decision (M03-OD-03); "logo app...
- **UC-037 Agro licence register** - PARTIAL: Register per branch, status chips derived in SQL, categories, checkLicenceForSale / assertLicenceAllowsSale ports with audited override. Scan upload pending storage; "expired licence blocks the invoice" and "licence numbers print...
- **UC-041 Tax configuration (GST)** - PARTIAL: Effective-dated append-only rates, HSN mapping (longest prefix), composition flag, rounding, taxRateOn / resolveHsnTax. No GST slab is pre-filled (M03-OD-12); the tax engine that consumes it is M11
- **UC-043 Print template settings** - PARTIAL: Per-type paper (A4/A5/80 mm/58 mm) and field toggles, mandatory-field rule, escaped sample-data preview. Real document PDF endpoint and QR generation need M07; non-hideable list is PROPOSED (M03-OD-06)
- **UC-044 Payment modes** - PARTIAL: Seven modes, ledger required to enable (DB + LedgerDirectory), VPA check. "UPI posts to the mapped ledger" needs M07/M10 posting
- **UC-045 General business policies** - PARTIAL: Typed settings with defaults, validation, audit, costing method scheduled at FY start. Business rules must read them (getSetting): negative stock (M05), edit window (M07), etc. Several defaults are PROPOSED (M03-OD-07)

## M04 Product Catalogue & Pricing

**Completed (8):** UC-046 Product category hierarchy; UC-047 Create product (SKU); UC-048 Edit product with change history; UC-049 Deactivate or archive product; UC-050 Brand and manufacturer master; UC-051 Units of measure and conversions; UC-052 Product variants and pack sizes; UC-054 Technical composition and grade

**Pending / partial / blocked (21):**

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

## M05 Inventory, Batch & Warehouse

**Completed (5):** UC-066 Opening Stock Entry; UC-067 Stock Ledger (Movement Journal); UC-071 Intra-Branch Warehouse Transfer; UC-075 Reorder Levels; UC-084 Item Movement History

**Pending / partial / blocked (34):**

- **UC-068 Stock Inquiry by Branch, Warehouse, Batch** - PARTIAL: GET /inventory/stock: on hand, reserved, available, batch + expiry, value only with inventory.value.view, branch scope in SQL. In-transit is always 0 until inter-branch transfers (UC-072); the POS quick-stock popup belongs to M07
- **UC-069 FEFO Batch Selection** - PARTIAL: One allocator (expiry first, expired/blocked skipped, split across batches) used by sales, transfers, write-offs; batch picker API GET /inventory/batches; manual later batch needs reason + permission when inventory.fefo_enforced...
- **UC-070 Stock Adjustment with Approval** - PARTIAL: Create / submit / approve / reject / cancel; reason mandatory; approver differs from creator and must be within their own limit; movements + journal on approval; decrease beyond available refused. Photo pending storage (CR-40); a...
- **UC-072 Inter-Branch Stock Transfer** - PENDING: Refused with INTER_BRANCH_NOT_SUPPORTED. Needs in-transit warehouse, dispatch / receive / discrepancy flow, e-way bill (M11)
- **UC-073 Physical Stock Count** - PENDING: Not started
- **UC-074 Count Variance Approval and Posting** - PENDING: Not started
- **UC-076 Low Stock Alerts** - PARTIAL: One open alert per product and branch (DB unique index), opens in the sale / receipt transaction, closes itself, GET /alerts?type=LOW_STOCK, event LowStockRaised. Delivery channels (M14), hourly scheduler (M16), one-click Create...
- **UC-077 Near-Expiry Alerts** - PARTIAL: Window from inventory.near_expiry_days (default 60), zero-stock batches ignored, value at risk from batch cost, suggested actions, event BatchNearExpiry. Scheduler / delivery pending (CR-37)
- **UC-078 Expired Stock Quarantine** - PARTIAL: Job marks expired batches; block, release (admin permission), extension request approved by a different user; expired stock moves to quarantine and is written off with a GL loss; expired batches are never sold. Document upload pe...
- **UC-079 Stock Valuation** - PARTIAL: GET /inventory/valuation?asOn= at weighted average from the ledger (any past date), by product or warehouse, COGS stamped on invoice lines. FIFO layers, landed cost (UC-107), reconciliation to the GL (UC-090) pending; cost kept p...
- **UC-080 Damaged and Return-to-Vendor Stock** - PARTIAL: Move to the damaged warehouse with a reason; write-off with Dr 5020 / Cr 1200; damaged stock is not sellable and not available. Over-limit write-off must go through an adjustment. Return to vendor now exists as the M06 purchase r...
- **UC-081 Negative Stock Prevention** - PARTIAL: Strict mode is enforced by an atomic guard plus a database CHECK, with the available quantity in the error; parallel race test. The allow-negative mode with a daily report is not built (CR-36, M05-OD-06)
- **UC-082 Stock Reservation** - PENDING: reserved already reduces availability, but no reservation documents or expiry exist
- **UC-083 Serial Number Tracking** - PENDING: Not started
- **UC-085 Slow-Moving and Dead Stock Analysis** - PENDING: Not started
- **UC-086 Stock Aging Report** - PENDING: Not started (batches already carry a received date)
- **UC-087 Goods in Transit Tracking** - PENDING: Needs UC-072
- **UC-088 Stock Freeze During Audit** - PENDING: Not started
- **UC-089 Barcode Scanning in Stock Operations** - PENDING: M04 holds barcodes and GET /products/by-barcode; stock screens do not scan yet
- **UC-090 Inventory to Accounts Reconciliation** - PENDING: Valuation and journals exist and agree in tests; the reconciliation report is not built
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

## M06 Procurement & Suppliers

**Completed (9):** UC-091 Supplier Master; UC-095 Create Purchase Order; UC-096 PO Approval by Value; UC-098 Goods Receipt Note (GRN); UC-099 Partial Receipt and Backorders; UC-101 Purchase Bill Entry with 3-Way Match; UC-102 Direct Purchase Without PO; UC-108 Purchase Price History; UC-297 PO-GRN-Invoice Three-Way Matching

**Pending / partial / blocked (17):**

- **UC-092 Supplier Contacts and Bank Details** - PARTIAL: Contacts; bank accounts with IFSC check, masked number (purchase.supplier.bank.view unmasks), PENDING until a different user verifies (DB CHECK), only a VERIFIED account can be paid, add / verify / retire audited. The notificatio...
- **UC-093 Purchase Requisition** - PENDING: Not in this slice (low-stock alert -> requisition needs M05 UC-076 hook)
- **UC-094 Requisition Approval** - PENDING: Not in this slice
- **UC-097 Send PO to Supplier** - PARTIAL: Only approved orders; send log (channel, status, who, when) shown on the order; APPROVED -> SENT. No PDF is generated and email / WhatsApp are only QUEUED: delivery needs M14 and the PDF library decision (M06-OD-11, CR-42/43)
- **UC-100 Quality Check and Rejection at Receipt** - PARTIAL: Received = accepted + rejected + damaged (DB CHECK), reasons, only accepted goes to sellable stock, rejected / damaged go to a non-sellable warehouse at zero cost. Printable rejection note and the discrepancy workflow (D2704 sect...
- **UC-103 Purchase Return and Debit Note** - PARTIAL: Against a posted bill line, capped at billed - returned, stock out at batch cost (M05), numbered debit note (series DEBIT_NOTE) reducing payable and input GST. One-step only; printable document and the D2802 lifecycle are pending...
- **UC-104 Supplier Payments** - PARTIAL: Voucher posts to the payment mode's ledger, FIFO or named allocation, cannot exceed outstanding, advance kept and allocated later, bank must be verified, bill status PAID / PART_PAID. TDS deduction (UC-206) is M11 (M06-OD-09)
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
- **UC-132 Day-End Closing** - PARTIAL: Summary by tender, returns, cancellations, discounts, credit sales and shift differences; open shifts block it; one closed day per branch and date; an invoice dated on a closed day needs pos.dayend.override. Cash deposited to the...
- **UC-133 Price Override With Approval** - PARTIAL: A typed price that differs from the resolved one needs sales.price.override, never above MRP (existing rule), a cut beyond price_override_pct needs .unlimited; the line records that it was overridden. Approval queue and "subsidiz...
- **UC-134 Loyalty Points Earning** - PENDING: Not in this slice
- **UC-135 Loyalty Points Redemption** - PENDING: Not in this slice
- **UC-136 Wholesale and Dealer (B2B) Sale** - PARTIAL: wholesale: true needs sales.wholesale and a customer with a valid GSTIN (B2B_GSTIN_REQUIRED); buyer GSTIN and place of supply on the invoice, IGST for another state; the dealer price list applies through the customer category (M0...
- **UC-137 E-Invoice (IRN) Generation** - BLOCKED: Needs the GSP / IRP provider, franchise credentials storage and the commercial decision; not started
- **UC-138 E-Way Bill Generation** - BLOCKED: Needs the GSP provider and thresholds; not started
- **UC-140 Rule-Based Cross-Sell Suggestions at POS** - PENDING: Needs the crop-product map (M04 UC-065)

## M08 Customer

**Completed (23):** UC-141 Farmer and Customer Registration; UC-142 Farm Profile; UC-143 Seasonal Crop Plan; UC-144 Customer Categories; UC-147 Consent Management; UC-148 Customer Purchase History; UC-149 Interaction and Field Visit Log; UC-150 Customer Complaints and Feedback; UC-151 Complaint Resolution Workflow; UC-152 Farmer Groups and FPOs; UC-153 Bulk Customer Import; UC-154 Duplicate Detection and Merge; UC-156 Rule-Based Customer Segmentation; UC-157 Village and Territory Master; UC-160 Customer Data Deletion and Anonymization; UC-336 Households and Contacts; UC-337 Multiple Plots per Farm; UC-338 Multiple Farms per Farmer; UC-339 Crop Cycle History; UC-340 Crop Input Application History; UC-341 Seasonal Purchase Plan; UC-343 Expert Consultation Booking; UC-347 Communication Preferences

**Pending / partial / blocked (11):**

- **UC-145 Customer 360 View** - PARTIAL: Land, current crops, purchases by season, credit and aging, complaints, interactions, service cases, follow-ups, applications, bookings, household, loyalty, consents. No open orders and no AI insights (not built).
- **UC-146 Customer KYC Documents** - PARTIAL: AES-256-GCM encrypted in the database (needs KYC_ENCRYPTION_KEY, else 503), number masked, every view and refused view logged, expiry shown. Object storage (M02-OD-14) is still open: files live in the DB.
- **UC-155 Greetings and Occasion Messages** - PARTIAL: Rules, daily job, consent and preference checks, quiet hours, weekly cap, de-duplication, message log. No SMS / WhatsApp gateway is connected, so messages stay QUEUED and are never marked sent. Needs the M14 provider.
- **UC-158 Field Officer Assignment** - PARTIAL: Only Field Officers can be assigned, history kept, officer filters on customers, aging and reminders. Read access of a field officer is not yet limited to their own territory.
- **UC-159 Customer Self-Service Portal** - PARTIAL: Mobile OTP (HMAC, five tries, rate limited), session bound to one customer of one franchise, invoices, ledger, outstanding, loyalty, crops, UPI pay link. Needs COMMS_SECRET; code is returned only with PORTAL_DEV_OTP. Web page por...
- **UC-342 Agronomist Service Cases** - PARTIAL: Cases with advice that must name its source, earlier advice shown first. No knowledge base, so no suggested advice.
- **UC-344 Complaint SLA and Trends** - PARTIAL: SLA by severity, breach escalation, trends by category, severity, month and batch. The default SLA hours are an assumption until the owner confirms (UC-344-OD-01). The sweep runs on a timer when CRM_SCHEDULE_MINUTES is set (apps/...
- **UC-345 Loyalty Tiers** - PARTIAL: Tier ladder rules, grace period, a customer sees why, append-only points ledger, tier migration report. Points are added by hand: automatic accrual from sales and the discount at the counter are not built (UC-134/135).
- **UC-346 Consent Registry** - PARTIAL: See UC-147. The seeded wording is a DRAFT marked as such and needs legal review (UC-346-OD-01).
- **UC-348 Farmer Groups, FPOs, Co-operatives** - PARTIAL: See UC-152. Allocation of a group invoice to members is open (UC-348-OD-01).
- **UC-350 Segments and Retention Cohorts** - PARTIAL: Segments and minimum cohort size done. Retention cohort charts are not built.

## M09 Credit & Collections

**Completed (2):** UC-164 Receive Customer Payment; UC-167 Receivables Aging Report

**Pending / partial / blocked (13):**

- **UC-161 Credit Limit Setup** - PARTIAL: Limit (0 = cash only), optional season limit, history kept, optimistic lock. A limit above the approver's role limit is not enforced yet (the API passes no role limit; APPROVAL_REQUIRED exists in the domain); season limit is stor...
- **UC-162 Credit Terms and Harvest-Linked Due Dates** - PARTIAL: Net N days and fixed calendar date (31 Feb becomes month end), due date never before the invoice date; falls back to M03 credit.default_days. Crop-linked terms need M08 UC-143
- **UC-163 Overdue Interest** - PENDING: Not in this slice
- **UC-165 Payment Allocation** - PARTIAL: FIFO or manual, never above the item balance (database trigger), later allocation of an on-account receipt, append-only entries. Unallocate / re-allocate and interest-note priority are not built
- **UC-166 Customer Ledger and Statement** - PARTIAL: Ledger from the M10 party sub-ledger with opening and running balance (equals receivables, tested). Statement PDF in the customer language and WhatsApp sharing are not built
- **UC-168 Automated Collection Reminders** - PENDING: Needs M14 and M16
- **UC-169 Collection Follow-Up Tasks** - PENDING: Not in this slice
- **UC-170 Promise-to-Pay Tracking** - PENDING: Not in this slice
- **UC-171 Cheque Management** - PENDING: Not in this slice
- **UC-172 Credit Hold on Overdue** - PARTIAL: Manual hold and release with a reason (database CHECK), blocks credit sales and still allows cash. Automatic rules (overdue days / amount, bounced cheque) need the thresholds (M07-OD-07)
- **UC-173 Bad Debt Write-Off** - PENDING: Not in this slice
- **UC-174 Guarantor Records** - PENDING: Not in this slice
- **UC-175 Settlement Discount** - PENDING: Not in this slice

## M11 Compliance & Tax

**Completed (0):** none yet

**Pending / partial / blocked (12):**

- **UC-201 GSTR-1 Data Preparation** - PENDING: Not in this slice. The sales register carries the split by document; snapshots, B2B / B2C sections and the JSON export are not built (M11 may not import M07: it needs a port)
- **UC-202 GSTR-3B Summary** - PENDING: Not in this slice
- **UC-203 HSN Summary Report** - PARTIAL: GET /reports/hsn-summary: outward supplies by HSN with quantity, taxable value and tax, net of returns; products without HSN listed as errors. UQC and the 4 / 6 digit setting are not built; it lives in the sales module, not M11
- **UC-204 Input Tax Credit Register** - PENDING: Not in this slice
- **UC-205 Reverse Charge Handling** - PENDING: Not in this slice (CR-45)
- **UC-206 TDS and TCS Configuration** - PENDING: Not in this slice
- **UC-207 Licence-Based Sale Enforcement** - PARTIAL: assertSaleCompliance: sale blocked without a valid licence of the product category at the branch on the document date, with the policy-gated Franchise Admin override (reason, audited). The purchase-side check and the daily expiri...
- **UC-208 Pesticide Sale and Stock Register** - PENDING: Crop / pest / dose are captured on the line; the register report is not built
- **UC-209 Fertilizer Stock and Sale Register** - PENDING: Needs UC-130
- **UC-210 Seed Lot Register** - PENDING: Not in this slice
- **UC-211 Banned and Restricted Ingredient Management** - PENDING: M04 keeps an interim franchise-owned list (CR-32)
- **UC-212 Compliance Document Vault and Audit Export** - PENDING: Needs the storage decision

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

## Conformance register: 28 open or partly mitigated of 41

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
- **CR-42** (Low) M06 has no PDF output (purchase order, debit note, ledger) and no XLSX export of the ledger or register; the register exports CSV only (formula-injec... - Open
- **CR-43** (Medium) Sending a purchase order only records the send and queues it (status QUEUED); no email / WhatsApp delivery exists, and bank-change, overdue-order and... - Open
- **CR-44** (Medium) A bill rate that differs from the order is posted to purchase price variance (5040) as D2704 section 7 says, not into inventory cost / WAC as UC-101... - Open
- **CR-45** (High) Input GST is booked in full on the bill: no reverse charge for unregistered suppliers (UC-205), no TDS on payments (UC-206), no blocked-credit / ITC... - Open
- **CR-46** (Medium) A purchase return is posted in one step; the D2802 lifecycle (approve, dispatch, acknowledge, settle), supplier claims, credit-note receipt and repla... - Open
- **CR-47** (Medium) The Purchases screens (apps/web/src/pages/purchase.js) were not exercised in a real browser; API behaviour is covered by tests - Open
- **CR-48** (Medium) The Sales screens (apps/web/src/pages/sales.js) were not exercised in a real browser; keyboard shortcuts are labelled, not bound; API behaviour is co... - Open
- **CR-49** (Medium) Invoices print as HTML (no PDF), and nothing is delivered by WhatsApp / SMS / e-mail: no PDF library is installed and M14 does not exist; credit-note... - Open
- **CR-50** (Medium) Where the source says "approval" (discount over limit, price cut, late return, refund over limit, credit over limit, cash difference) M07 requires a... - Open
- **CR-51** (High) The GST engine, the place-of-supply reading and rounding rules are PROPOSED; no GSTR returns, ITC, reverse charge, TCS, cess, e-invoice or e-way bill... - Open
- **CR-52** (Medium) Customer data is not anonymised or merged, consent opt-out has no channel, KYC documents and farm / crop data do not exist; credit has no unallocate,... - Open
- **CR-53** (Low) Sales reports and aging read other modules' tables in SQL joins (customer, catalogue, inventory batch) for names and filters instead of calling ports - Open

## How to keep this current

1. When a use case moves, edit its row in `docs/modules/Mxx-status.md` (status + what exists / what remains). Add `Mxx-status.md` for a new module (same table shape).
2. Record design choices in a new `docs/adr/` file and gaps in `docs/architecture/conformance-register.md`.
3. Run `npm run docs:progress` (regenerates this file). `npm run verify` fails if you forget.
