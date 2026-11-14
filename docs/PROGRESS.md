# AGRO 360 AI - implementation progress

> **Generated** by `npm run docs:progress` from the module trackers in `docs/modules/`. Do not edit by hand: change the tracker (or an ADR / the conformance register) and regenerate. A test fails if this file is stale.

Nothing here is ACCEPTED: acceptance needs named owner approval (Execution Governance step 6). DONE = implemented and covered by automated tests; BLOCKED = needs another module or an owner decision.

## Modules at a glance

| Module | Use cases | Done | Partial | Pending | Blocked | Tracker |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| M01 Platform & Franchise Management | 24 | 13 | 6 | 1 | 4 | [M01-status.md](modules/M01-status.md) |
| M02 Identity, Access & Security | 19 | 13 | 6 | 0 | 0 | [M02-status.md](modules/M02-status.md) |
| M03 Organisation & Configuration | 10 | 6 | 4 | 0 | 0 | [M03-status.md](modules/M03-status.md) |
| M04 Product Catalogue & Pricing | 30 | 20 | 6 | 4 | 0 | [M04-status.md](modules/M04-status.md) |
| M05 Inventory, Batch & Warehouse | 42 | 32 | 7 | 2 | 1 | [M05-status.md](modules/M05-status.md) |
| M06 Procurement & Suppliers | 28 | 28 | 0 | 0 | 0 | [M06-status.md](modules/M06-status.md) |
| M07 Sales, POS & Billing | 30 | 16 | 11 | 0 | 3 | [M07-status.md](modules/M07-status.md) |
| M08 Customer | 35 | 30 | 5 | 0 | 0 | [M08-status.md](modules/M08-status.md) |
| M09 Credit & Collections | 15 | 15 | 0 | 0 | 0 | [M09-status.md](modules/M09-status.md) |
| M10 Accounting & Finance | 44 | 39 | 4 | 1 | 0 | [M10-status.md](modules/M10-status.md) |
| M11 Compliance & Tax | 26 | 16 | 10 | 0 | 0 | [M11-status.md](modules/M11-status.md) |
| M12 Workforce & Payroll | 10 | 10 | 0 | 0 | 0 | [M12-status.md](modules/M12-status.md) |
| M13 Reports & Analytics | 20 | 12 | 5 | 0 | 3 | [M13-status.md](modules/M13-status.md) |
| M15 AI & Intelligence | 49 | 49 | 0 | 0 | 0 | [M15-status.md](modules/M15-status.md) |
| M16 Integration, Portals & Platform Reliability | 39 | 25 | 8 | 6 | 0 | [M16-status.md](modules/M16-status.md) |
| **Tracked so far** | **421** | **324** | **72** | **14** | **11** | |

Modules without a tracker yet (not started): M14. The full scope is in `06_Modules/README.md` of the documentation pack (445 use cases).

## M01 Platform & Franchise Management

**Completed (13):** UC-001 Create franchise; UC-002 Franchise id and code; UC-005 List / search; UC-007 Edit profile; UC-009 Terminate with export; UC-010 Plans; UC-011 Assign plan + overrides; UC-014 Support access; UC-017 Announcements; UC-018 Audit viewer; UC-019 Full data export; UC-422 Tenant feature entitlements; UC-424 White-label branding

**Pending / partial / blocked (11):**

- **UC-003 Auto-provision defaults** - PARTIAL: Orchestration, leasing, resume and readiness gate done. M02 (identity.defaults) and M03 (org.defaults) provisioners now registered by default and tested; M04 and M10 (default chart of accounts, D2708) provisioners now registered;...
- **UC-004 Admin user + invite** - PARTIAL: FranchiseCreated + the M02 worker create the IdP account and send the Keycloak invite (verified live for ordinary users). Delivery via M14 channels (SMS) and invite expiry (M02-OD-09) pending
- **UC-006 Detail and health** - PARTIAL: Profile, plan, entitlements, provisioning, audit and now this month's metered usage (invoices, messages, ...) are in the detail (test m01-platform-extras). Branch count, user count, last activity and storage still come from the o...
- **UC-008 Suspend / reactivate** - PARTIAL: API gate + events done. IdP session revocation on FranchiseSuspended now done (M02 consumer, tested). Job skipping now done (M16 runner: a suspended franchise runs no scheduled or manual job, tested); read-only mode not decided
- **UC-012 Enforce usage limits** - PARTIAL: assertWithinLimit + recordUsage (atomic, concurrency-tested). Wired in the callers: limit.branches (M03), limit.users (M02), limit.skus (M04) and now limit.invoices_per_month (every finalized invoice is metered in the sale's own...
- **UC-013 Platform users** - BLOCKED: Needs M02/Keycloak 2FA and break-glass decision (M01-OD-08)
- **UC-015 Global master data** - BLOCKED: Needs governance of GST rates / crop / restricted-ingredient lists (M01-OD-10) and tax review
- **UC-016 Product template catalog** - PENDING: Depends on M04 and UC-015
- **UC-020 Subscription billing records** - BLOCKED: Currency, tax, proration, gateway are commercial/tax decisions
- **UC-421 Subscription and contract billing** - BLOCKED: As UC-020
- **UC-423 Usage metering** - PARTIAL: Idempotent monthly metering for the 3 per-month limits done; invoices are now metered by the sale (UC-012). Remaining: messages are not yet metered by M14; stock-type metrics (storage, devices) and feeding platform views are pend...

## M02 Identity, Access & Security

**Completed (13):** UC-021 Login with franchise code; UC-022 Logout / revocation; UC-023 Refresh rotation; UC-027 Franchise users; UC-028 Custom roles; UC-029 Permission matrix; UC-030 Branch scoping; UC-031 Sessions / devices; UC-032 Brute-force lockout; UC-035 Tenant isolation; UC-398 Device registration / revocation; UC-399 Device permissions; UC-403 Security incident workflow

**Pending / partial / blocked (6):**

- **UC-024 Forgot / reset password** - PARTIAL (PARTIAL / BLOCKED): Keycloak e-mail reset works (SMTP to Mailpit in dev). SMS OTP needs M14 channels; 3 requests/hour policy not configurable in Keycloak without a custom authenticator
- **UC-025 Password policy** - PARTIAL: Per-franchise policy stored with source floors (8 chars, letters+numbers, last 3), GET/PUT /settings/security. Applying it inside Keycloak per franchise is not possible in one realm (policy is realm-wide) - needs a custom authent...
- **UC-026 TOTP 2FA** - PARTIAL: Admin MFA reset (audited, reason, sessions revoked) and per-role requirement stored. Enrolment/challenge is Keycloak; mandating MFA per franchise role needs the same custom authenticator
- **UC-033 Profile / preferences** - PARTIAL: GET/PUT /me/preferences (language en/hi/mr with English fallback, date format, theme, printer, default branch, display name). Photo upload pending storage decision M02-OD-14
- **UC-034 Approval limits** - PARTIAL: Role limits, maker-checker approvals done. Limits are applied by the owning modules: stock adjustment value (M05), PO value without approval (M06), credit limit, line and bill discount, price override, cash refund (M07). A role d...
- **UC-404 Session / device anomaly monitoring** - PARTIAL: Event ingestion + two rules (many failures from several addresses; token reuse). No automatic feed from Keycloak events yet (needs the Keycloak event listener); AI-based anomaly scoring belongs to M15

## M03 Organisation & Configuration

**Completed (6):** UC-038 Branch management; UC-039 Warehouse management; UC-040 Financial year setup and locking; UC-041 Tax configuration (GST); UC-042 Document number series; UC-044 Payment modes

**Pending / partial / blocked (4):**

- **UC-036 Franchise company profile** - PARTIAL: GET/PUT /settings/company: PAN/GSTIN/IFSC validation, GSTIN must embed PAN and state, optimistic lock, history for "new documents only", audit names fields never values. The printed invoice (HTML and PDF) now shows the trade name...
- **UC-037 Agro licence register** - PARTIAL: Register per branch, status chips derived in SQL, categories, checkLicenceForSale / assertLicenceAllowsSale ports with audited override; an expired licence blocks the sale through the M11 sale rules (UC-207). Renewal sweep POST /...
- **UC-043 Print template settings** - PARTIAL: Per-type paper (A4/A5/80 mm/58 mm) and field toggles, mandatory-field rule (a tax invoice cannot hide licence numbers), escaped sample-data preview. The invoice is now also a real PDF: GET /sales/invoices/:id/pdf (small built-in...
- **UC-045 General business policies** - PARTIAL: Typed settings with defaults, validation, audit, costing method scheduled at FY start; owner decision CR-35: weighted average is the books method. A test (m03-rest) fails if a setting is defined and no module reads it, unless it...

## M04 Product Catalogue & Pricing

**Completed (20):** UC-046 Product category hierarchy; UC-047 Create product (SKU); UC-048 Edit product with change history; UC-049 Deactivate or archive product; UC-050 Brand and manufacturer master; UC-051 Units of measure and conversions; UC-052 Product variants and pack sizes; UC-053 HSN and GST mapping; UC-054 Technical composition and grade; UC-058 Branch-specific pricing; UC-061 Bulk product import; UC-064 Subsidized fertilizer configuration; UC-065 Crop-product mapping; UC-289 Wholesale and retail price tiers; UC-290 Product bundles and kits; UC-318 Fertilizer grade and nutrient attributes; UC-319 Seed variety and crop attributes; UC-320 Pesticide active ingredient and classification; UC-322 Product label and instruction versioning; UC-334 Product substitution compatibility constraints

**Pending / partial / blocked (10):**

- **UC-055 Batch and lot tracking settings** - PARTIAL: Flags with category defaults; stock receipts refuse a missing batch (BATCH_REQUIRED). The M06 receipt refuses a missing batch (GRN_BATCH_REQUIRED) and a clashing expiry for a batch number (BATCH_EXPIRY_CONFLICT); batch numbers ar...
- **UC-056 Expiry and shelf-life rules** - PARTIAL: Expiry flag, shelf life, computeExpiry, receipts refuse a batch without expiry (EXPIRY_REQUIRED), expired batches not issued (M05). The M06 receipt computes the expiry from the manufacturing date and shelf life and refuses a past...
- **UC-057 Pricing and price lists** - PARTIAL: Draft/publish/revise/end lists, fixed or percent lines, MRP check, deterministic priceFor (customer > category > default) returning list and revision. Sale now resolves the price when a line has no typed price (customer > categor...
- **UC-059 Barcode generation and label printing** - PARTIAL: Internal EAN-13 (2-prefix range), manufacturer barcodes validated, unique per franchise, lookup by barcode, label data + SVG symbol and browser print sheet. Server PDF and batch/expiry labels pending (library decision M04-OD-09)
- **UC-060 Product images and documents** - PENDING: Needs the storage decision (M02-OD-14)
- **UC-062 Bulk product export** - PARTIAL: Same columns as import, filter-aware, cost only with permission, formula-injection guard, export then re-import = unchanged. Synchronous up to 10,000 rows; background job pending
- **UC-063 Regulated and restricted product flags** - PARTIAL: Regulated type (FERTILIZER/PESTICIDE/SEED/NONE), flags, banned/sale-blocked. Sales refuses non-sellable products and checks the M03 licence for the regulated type. Sale requires farmerRef (stored on the invoice) when a product ne...
- **UC-288 Customer-specific price lists** - PENDING: Needs M08; assignments already support customer ids
- **UC-321 Safety Data Sheet records** - PENDING: Needs storage decision
- **UC-G03 Competitor price capture and comparison** - PENDING: Draft use case, not approved

## M05 Inventory, Batch & Warehouse

**Completed (32):** UC-066 Opening Stock Entry; UC-067 Stock Ledger (Movement Journal); UC-068 Stock Inquiry by Branch, Warehouse, Batch; UC-071 Intra-Branch Warehouse Transfer; UC-072 Inter-Branch Stock Transfer; UC-073 Physical Stock Count; UC-074 Count Variance Approval and Posting; UC-075 Reorder Levels; UC-079 Stock Valuation; UC-080 Damaged and Return-to-Vendor Stock; UC-082 Stock Reservation; UC-083 Serial Number Tracking; UC-084 Item Movement History; UC-085 Slow-Moving and Dead Stock Analysis; UC-086 Stock Aging Report; UC-087 Goods in Transit Tracking; UC-088 Stock Freeze During Audit; UC-089 Barcode Scanning in Stock Operations; UC-090 Inventory to Accounts Reconciliation; UC-299 Stock Reservation and Allocation; UC-300 In-Transit Stock Management; UC-303 Safety Stock Policy Management; UC-304 Economic Order Quantity and Lot Sizing; UC-306 Inventory Valuation Method Configuration; UC-308 Stock Movement Genealogy; UC-309 Inventory Ageing Buckets; UC-310 Stock Discrepancy Investigation; UC-312 Reservation Expiry Management; UC-313 Stock Transfer Approval Matrix; UC-314 Warehouse Capacity Management; UC-315 Cycle-Count Scheduling; UC-G06 Loading and Unloading Record

**Pending / partial / blocked (10):**

- **UC-069 FEFO Batch Selection** - PARTIAL: One allocator (expiry first, expired/blocked skipped, split across batches) used by sales, transfers, write-offs; batch picker GET /inventory/batches. A sale line can now name its batch (batchId): taken from that batch only; with...
- **UC-070 Stock Adjustment with Approval** - PARTIAL: Create / submit / approve / reject / cancel; reason mandatory; approver differs from creator and must be within their own limit; movements + journal on approval; decrease beyond available refused. Photo pending storage (CR-40); a...
- **UC-076 Low Stock Alerts** - PARTIAL: One open alert per product and branch (DB unique index), opens in the sale / receipt transaction, closes itself, GET /alerts?type=LOW_STOCK, event LowStockRaised. One-click Create PO: POST /procurement/requisitions/from-alert/:al...
- **UC-077 Near-Expiry Alerts** - PARTIAL: Window from inventory.near_expiry_days (default 60), zero-stock batches ignored, value at risk from batch cost, suggested actions, event BatchNearExpiry. The scheduler now runs the stock job on its timer (CRM_SCHEDULE_MINUTES, ap...
- **UC-078 Expired Stock Quarantine** - PARTIAL: Job marks expired batches; block, release (admin permission), extension request approved by a different user; expired stock moves to quarantine and is written off with a GL loss; expired batches are never sold. Document upload pe...
- **UC-081 Negative Stock Prevention** - PARTIAL: Strict mode is enforced by an atomic guard plus a database CHECK, with the available quantity in the error; parallel race test. The allow-negative mode with a daily report is not built (CR-36, M05-OD-06)
- **UC-302 Reorder Point Calculation** - PARTIAL: GET /inventory/reorder-suggestion: demand per day from SALE_ISSUE x (lead time + safety days), a suggestion only (M05-OD-04). The lead time now comes from the product's supplier history through a port (observed average of receive...
- **UC-307 Negative-Stock Policy Management** - BLOCKED: Needs the owner's decision on classes and period (D2705-OD-04 / M05-OD-06); stock stays blocked until then (CR-36)
- **UC-G17 RFID Tag Tracking for Warehouse Items** - PENDING: Draft use case, not approved
- **UC-G19 IoT Temperature and Humidity Monitoring** - PENDING: Draft use case, not approved

## M06 Procurement & Suppliers

**Completed (28):** UC-091 Supplier Master; UC-092 Supplier Contacts and Bank Details; UC-093 Purchase Requisition; UC-094 Requisition Approval; UC-095 Create Purchase Order; UC-096 PO Approval by Value; UC-097 Send PO to Supplier; UC-098 Goods Receipt Note (GRN); UC-099 Partial Receipt and Backorders; UC-100 Quality Check and Rejection at Receipt; UC-101 Purchase Bill Entry with 3-Way Match; UC-102 Direct Purchase Without PO; UC-103 Purchase Return and Debit Note; UC-104 Supplier Payments; UC-105 Supplier Ledger and Outstanding; UC-106 Company Schemes and Claims Tracking; UC-107 Landed Cost Allocation; UC-108 Purchase Price History; UC-109 Supplier Performance Rating; UC-110 Purchase Register; UC-296 Goods Receipt Note (GRN) Management; UC-297 PO-GRN-Invoice Three-Way Matching; UC-298 Supplier Return Settlement; UC-301 Supplier Lead-Time History; UC-305 Landed-Cost Allocation; UC-311 Shortage and Damage Claims; UC-G04 Supplier Quotation Request (RFQ) and Quote; UC-G05 Quotation Comparison and Award

## M07 Sales, POS & Billing

**Completed (16):** UC-111 POS Billing Screen; UC-112 Customer Selection and Quick Add at POS; UC-116 Split and Multi-Mode Payment; UC-118 GST Tax Invoice Generation; UC-121 Hold and Resume Bill; UC-122 Quotation (Estimate); UC-123 Sales Order and Seasonal Booking; UC-124 Advance Receipt Against Booking; UC-125 Convert Quotation or Order to Invoice; UC-126 Delivery Challan and Delivery Tracking; UC-130 Subsidized Fertilizer Sale Record; UC-131 Shift and Cash Drawer Open and Close; UC-132 Day-End Closing; UC-134 Loyalty Points Earning; UC-139 Sales Register and Day Book; UC-140 Rule-Based Cross-Sell Suggestions at POS

**Pending / partial / blocked (14):**

- **UC-113 Batch Auto-Selection at POS** - PARTIAL: FEFO allocation (M05) is automatic, expired / quarantined batches are never sold, a line splits over batches and shows batch + expiry on the invoice. A line may now choose a batch (batchId): with FEFO enforced, a later batch need...
- **UC-114 Discounts Within Limits** - PARTIAL: Line discount (percent or amount) and bill discount (shared over the lines by value, exact to the paisa) checked against the role limits line_discount_pct / bill_discount_pct (M02); no limit configured = no discount (fail closed,...
- **UC-115 Promotional Schemes and Offers** - PARTIAL: Schemes (percent or rupee off a product from a minimum quantity, within dates) made by one person and activated by another, ended; POST /sales/promotions/evaluate returns the best applicable scheme per line and the next offer ('a...
- **UC-117 Credit Sale with Limit Check** - PARTIAL: Limit, hold and active status checked under a per-customer lock (parallel bills cannot both pass); due date from the customer terms (Net N days / fixed date) or the franchise default days; receivable registered; over the limit re...
- **UC-119 Bill of Supply and Mixed Taxability** - PARTIAL: Composition dealer (no tax can be charged) or an invoice whose lines are all exempt / nil / non-GST gets a BILL_OF_SUPPLY from its own series. Mixed invoices follow one approach only: a single tax invoice with zero tax on the exe...
- **UC-120 Print and Share Invoice** - PARTIAL: Print-ready HTML (A4 or 80 mm) with GST split, HSN, batch / expiry, licence numbers and amount in words; a reprint is marked DUPLICATE COPY (print log); an invoice PDF (GET /sales/invoices/:id/pdf, built-in writer, English only);...
- **UC-127 Sales Return and Credit Note** - PARTIAL: Against a finalized invoice: quantity <= sold - returned; revenue and tax reversed at the original line values (exact slices; returns add up to the invoice to the paisa); stock back to the sold batch at original cost, expired bat...
- **UC-128 Invoice Cancellation** - PARTIAL: Mandatory reason; stock back at cost, all journals reversed by new journals (today, or the invoice date when cancel_on_original_date and the period is open), receivable closed, number kept as CANCELLED, no delete ever (database t...
- **UC-129 Regulated Product Sale Validation** - PARTIAL: M11 assertSaleCompliance before stock moves: sellable / not banned (M04), valid branch licence per regulated category (M03; Franchise Admin override only when the policy allows, with a reason), farmer ID reference, crop / target...
- **UC-133 Price Override With Approval** - PARTIAL: A typed price that differs from the resolved one needs sales.price.override, never above MRP (existing rule), a cut beyond price_override_pct needs .unlimited; the line records that it was overridden. Subsidized items are never o...
- **UC-135 Loyalty Points Redemption** - BLOCKED: Needs two owner decisions that are not recorded: the rupee value of a point and the accounting of redeemed points (expense, or a reduction of revenue, with the points liability). Until then redemption is NOT built and no default...
- **UC-136 Wholesale and Dealer (B2B) Sale** - PARTIAL: wholesale: true needs sales.wholesale and a customer with a valid GSTIN (B2B_GSTIN_REQUIRED, checksum verified); buyer GSTIN and place of supply on the invoice, IGST for another state; dealer price list through the customer categ...
- **UC-137 E-Invoice (IRN) Generation** - BLOCKED: Needs the GSP / IRP provider, franchise credentials storage and the commercial decision; not started
- **UC-138 E-Way Bill Generation** - BLOCKED: Needs the GSP provider and thresholds; not started

## M08 Customer

**Completed (30):** UC-141 Farmer and Customer Registration; UC-142 Farm Profile; UC-143 Seasonal Crop Plan; UC-144 Customer Categories; UC-147 Consent Management; UC-148 Customer Purchase History; UC-149 Interaction and Field Visit Log; UC-150 Customer Complaints and Feedback; UC-151 Complaint Resolution Workflow; UC-152 Farmer Groups and FPOs; UC-153 Bulk Customer Import; UC-154 Duplicate Detection and Merge; UC-155 Greetings and Occasion Messages; UC-156 Rule-Based Customer Segmentation; UC-157 Village and Territory Master; UC-158 Field Officer Assignment; UC-160 Customer Data Deletion and Anonymization; UC-336 Households and Contacts; UC-337 Multiple Plots per Farm; UC-338 Multiple Farms per Farmer; UC-339 Crop Cycle History; UC-340 Crop Input Application History; UC-341 Seasonal Purchase Plan; UC-343 Expert Consultation Booking; UC-344 Complaint SLA and Trends; UC-346 Consent Registry; UC-347 Communication Preferences; UC-348 Farmer Groups, FPOs, Co-operatives; UC-350 Segments and Retention Cohorts; UC-G01 Local Agricultural Event Calendar

**Pending / partial / blocked (5):**

- **UC-145 Customer 360 View** - PARTIAL: Land, current crops, purchases by season, credit and aging, complaints, interactions, service cases, follow-ups, applications, bookings, household, loyalty, consents. Open sales orders and open quotations (M07, through a port; co...
- **UC-146 Customer KYC Documents** - PARTIAL: AES-256-GCM encrypted in the database (needs KYC_ENCRYPTION_KEY, else 503), number masked, every view and refused view logged, expiry shown. Object storage (M02-OD-14) is still open: files live in the DB.
- **UC-159 Customer Self-Service Portal** - PARTIAL: Mobile OTP (HMAC, five tries, rate limited), session bound to one customer of one franchise, invoices, ledger, outstanding, loyalty, crops, UPI pay link. Needs COMMS_SECRET; code is returned only with PORTAL_DEV_OTP. Web page por...
- **UC-342 Agronomist Service Cases** - PARTIAL: Cases with advice that must name its source, earlier advice shown first. No knowledge base, so no suggested advice.
- **UC-345 Loyalty Tiers** - PARTIAL: Tier ladder rules, grace period, a customer sees why, append-only points ledger, tier migration report, and purchase points added by the recompute (1 point per 100 rupees of spend, gross of returns, once; the rate is an assumptio...

## M09 Credit & Collections

**Completed (15):** UC-161 Credit Limit Setup; UC-162 Credit Terms and Harvest-Linked Due Dates; UC-163 Overdue Interest; UC-164 Receive Customer Payment; UC-165 Payment Allocation; UC-166 Customer Ledger and Statement; UC-167 Receivables Aging Report; UC-168 Automated Collection Reminders; UC-169 Collection Follow-Up Tasks; UC-170 Promise-to-Pay Tracking; UC-171 Cheque Management; UC-172 Credit Hold on Overdue; UC-173 Bad Debt Write-Off; UC-174 Guarantor Records; UC-175 Settlement Discount

## M10 Accounting & Finance

**Completed (39):** UC-176 Chart of Accounts; UC-177 Ledger Account Management; UC-179 Auto Posting from Purchases; UC-180 Auto Posting from Receipts and Payments; UC-181 Auto Posting from Inventory Events; UC-182 Manual Journal Voucher; UC-184 Contra Voucher; UC-185 Expense Management; UC-186 Bank Account Management; UC-187 Bank Reconciliation; UC-188 Cash Book and Bank Book; UC-189 Day Book; UC-190 Trial Balance; UC-191 Profit and Loss Statement; UC-192 Balance Sheet; UC-193 General Ledger Report; UC-194 Cost Centres (Branch Accounting); UC-195 Period Locking; UC-197 Reversal of Finalized Documents; UC-198 Petty Cash; UC-199 Branch-Wise Profit and Loss; UC-351 Double-Entry Journal Engine; UC-352 Chart of Accounts Management; UC-353 General Ledger Inquiry; UC-354 Journal Voucher Management; UC-355 Accounts Receivable and Payable Ageing; UC-358 Bank Statement Import; UC-359 Bank Reconciliation Suggestions; UC-360 Tax Liability Reconciliation; UC-361 Cash-Flow Actual and Forecast; UC-362 Working Capital Analysis; UC-363 Branch Financial Consolidation; UC-364 Accounting Period Close and Lock; UC-365 Immutable Financial Audit Trail; UC-366 Budget Management; UC-367 Expense Approval Workflow; UC-368 Financial Exception Queue; UC-369 Accounting Export Mapping; UC-370 Intercompany Transaction Management

**Pending / partial / blocked (5):**

- **UC-178 Auto Posting from Sales** - PARTIAL: Posting itself is built by M07 (receivable or cash / bank by tender, sales, output tax, round-off, COGS, discount; returns and cancellations reverse as LINKED reversals). M10 adds "Accounting entries" on every invoice, balanced-j...
- **UC-183 Payment and Receipt Vouchers (General)** - PARTIAL: Payment (expense accounts debited, cash / bank credited) and receipt vouchers with several items, cost centres, a bill / slip reference (required above a franchise amount), a warning for a cash payment above the franchise limit....
- **UC-196 Year-End Closing** - PARTIAL: Checks (last month open, no draft vouchers or expenses, books balance; warnings for open serious exceptions, open bank lines, earlier years), ONE closing journal on the last day moving profit or loss to 3900 Retained earnings by...
- **UC-200 Accounting Export (Tally and Generic)** - PARTIAL: Account mapping to the accountant's ledger names; journals of any period as generic CSV or Tally import XML (debits as negative deemed-positive entries, text escaped); the same period and content exports once (checksum in the log...
- **UC-356 Credit and Debit Adjustments** - PENDING: Not in this slice: an adjustment against one customer or supplier must also change their open items (M09 / M06); a manual journal never touches a party ledger

## M11 Compliance & Tax

**Completed (16):** UC-201 GSTR-1 Data Preparation; UC-202 GSTR-3B Summary; UC-203 HSN Summary Report; UC-204 Input Tax Credit Register; UC-206 TDS and TCS Configuration; UC-207 Licence-Based Sale Enforcement; UC-208 Pesticide Sale and Stock Register; UC-209 Fertilizer Stock and Sale Register; UC-210 Seed Lot Register; UC-211 Banned and Restricted Ingredient Management; UC-316 Product Registration Status Management; UC-317 Manufacturer and Dealer Authorisation Evidence; UC-326 Product Sample and Inspection Workflow; UC-327 Contamination and Quarantine Handling; UC-329 Jurisdiction-Specific Rule Configuration; UC-330 Restricted Transaction Validation

**Pending / partial / blocked (10):**

- **UC-205 Reverse Charge Handling** - PARTIAL: Reverse-charge rules as data (unregistered supplier, one supplier, one category), self-invoice series SI-, entry per bill, liability in GSTR-3B 3.1(d); the API posts Dr input tax 1300 / Cr 2250 and reverses through the linked rev...
- **UC-212 Compliance Document Vault and Audit Export** - PARTIAL: Document register with expiry, legal hold, access log, alerts at the configured lead times (run by the scheduler), renewal tasks, evidence packs as a ZIP with a checksum manifest. Remaining: documents hold a reference, not a file...
- **UC-323 Product Recall Notice Management** - PARTIAL: Recall with scope (product / batch), amend with a note, found / on hand / sold / quarantined / returned / unresolved (tested), customers masked unless allowed, quarantine and notify actions logged, closing needs unresolved units...
- **UC-324 Supplier-to-Customer Batch Traceability** - PARTIAL: Batch trace from receipt through movements to sales and returns, customers masked by permission, reconciles to the stock movements (tested). Farm application records (M08) are not linked
- **UC-325 Product Complaint and Incident Case Management** - PARTIAL: Cases with events, triage, escalation, decision; repeated incidents on a batch raise an alert event. Links to claims are free text
- **UC-328 Regulatory Document Expiry Management** - PARTIAL: One register across documents, registrations, authorisations and branch licences with alerts and renewal tasks. The alert job now runs on the scheduler (runExpiryAlerts, one alert per source and lead time). Remaining: delivery of...
- **UC-331 Regulator Report Template Management** - PARTIAL: Templates over fixed register sources with column choice, versions, approval by a different person, generated runs frozen with a checksum, CSV. Locking after period close needs the caller to say so
- **UC-332 Product Authenticity and Provenance Evidence** - PARTIAL: Checks VERIFIED / FAILED / UNVERIFIABLE with an evidence reference; FAILED opens a quarantine case. No manufacturer service adapter
- **UC-333 Agricultural Safety Incident Reporting** - PARTIAL: Incident with counts only (no names or health details), follow-ups, external report reference, recall-considered flag, reads audited. No scheduled reminders
- **UC-335 Regulatory Compliance Evidence Pack** - PARTIAL: Pack of register files for a scope, frozen with a checksum manifest, ZIP download. Same file-storage limit as UC-212

## M12 Workforce & Payroll

**Completed (10):** UC-213 Employee Master; UC-214 Attendance with Mobile Check-In; UC-215 Leave Management; UC-216 Salary Structure; UC-217 Monthly Payroll Processing; UC-218 Salary Payment and Payslips; UC-219 Sales Commission and Incentives; UC-220 Field Staff Visit Tracking; UC-221 Employee Advances and Recovery; UC-222 Staff Performance Report

## M13 Reports & Analytics

**Completed (12):** UC-223 Franchise Owner Dashboard; UC-226 Sales Analysis Reports; UC-227 Purchase Analysis Reports; UC-228 Inventory Reports; UC-229 Product Profitability; UC-230 Collection Efficiency; UC-231 Seasonal Comparison Report; UC-232 Tax Summary Reports; UC-233 Custom Report Builder (Saved Views); UC-237 Expiry and Damage Loss Report; UC-239 Customer Analytics Report; UC-240 Cross-Branch Comparison

**Pending / partial / blocked (8):**

- **UC-224 Branch Manager Dashboard** - PARTIAL: GET /reports/dashboard/branch: today's sales and bills against yesterday, sales by hour, open POS shifts, approvals waiting, payment promises due, low-stock and near-expiry alerts, overdue receivables, stock value, top products,...
- **UC-225 Platform Super Admin Dashboard** - PARTIAL: GET /platform/dashboard (platform token only): franchises by status, growth, plans in use, usage this month, franchises with set-up problems, newest franchises; reads platform tables only. Screen and tests done. Remaining: AI usa...
- **UC-234 Scheduled Report Delivery** - BLOCKED: A schedule that never delivers would mislead, so none is stored. Needs M16 scheduled jobs and an M14 e-mail / WhatsApp channel to staff (the M14 outbox only addresses customers; a mock provider now exists but staff addressing is...
- **UC-235 Report Export** - PARTIAL: Every report answers ?format=csv (byte-order mark for Hindi and Marathi, formula-injection guard), ?format=xlsx (a real Excel file built without a library) and ?format=pdf (built-in writer, A4 landscape, heading on every page, pa...
- **UC-236 Audit Trail Report** - PARTIAL: GET /reports/audit (needs identity.security.manage): filter by user, action, record type, outcome and dates, summary by area with failures, CSV; report exports are themselves audited. Remaining: before / after values appear only...
- **UC-238 Staff Productivity Report** - PARTIAL: GET /reports/staff/productivity: bills, sales, average bill, discount %, returns, voided bills, shift hours and bills per hour per cashier. Remaining: average billing time needs the time a bill was started, which the invoice does...
- **UC-420 Multi-Entity Analytics (V2 proposed)** - BLOCKED: Proposed feature; needs the multi-entity model decision
- **UC-G08 Transportation Cost Analysis (draft)** - BLOCKED: Draft, unapproved gap-closure use case; needs the transport cost data model and an owner decision

## M15 AI & Intelligence

**Completed (49):** UC-249 AI Business Assistant (Chat); UC-250 Natural-Language Report Generation; UC-251 Demand Forecasting per SKU and Branch; UC-252 Seasonal Demand Planning; UC-253 AI Reorder Suggestions; UC-254 Pest and Disease Identification from Photo; UC-255 Product Recommendation for Identified Problem; UC-256 Crop Advisory Generation; UC-257 Weather-Based Alerts; UC-258 Customer Credit Risk Scoring; UC-259 Collection Prioritization; UC-260 Inactive and Churn-Risk Customer Detection; UC-261 Transaction Anomaly Detection; UC-262 Pricing Suggestions; UC-263 Expiry Risk and Liquidation Suggestions; UC-264 Smart Multilingual Product Search; UC-265 Voice Input for Billing and Search; UC-266 Supplier Invoice OCR to Draft Bill; UC-267 AI Marketing Message Drafts; UC-268 Weekly AI Business Insights; UC-269 AI Action Authorization and Audit; UC-270 AI Governance, Quotas and Evaluation; UC-371 Daily Exception Digest; UC-372 Forecast Explainability; UC-373 Forecast Accuracy Dashboard; UC-374 Model Drift Detection; UC-375 Seasonal Anomaly Detection; UC-376 Supplier Price Anomaly Detection; UC-377 Cash-Flow Risk Alerts; UC-378 Procurement Budget Scenario Analysis; UC-379 Natural-Language Report Drafting; UC-380 Natural-Language Report Filters; UC-381 Data-Quality Scoring; UC-382 Recommendation Feedback Capture; UC-383 Human Approval Policy Management; UC-384 Action Simulation and Dry-Run; UC-385 Enterprise Risk Register; UC-386 Cross-Branch Intelligence; UC-387 Model Champion-Challenger Comparison; UC-388 Recommendation Outcome Tracking; UC-389 Anomaly Investigation Workspace; UC-390 AI Decision Provenance and Audit; UC-G09 Product Label Scan to Draft Attributes; UC-G10 Document Classification; UC-G11 Village Demand Model and Purchasing-Power Trends; UC-G12 Crop Distribution Heatmap and Predicted Shortage Map; UC-G13 Staff Training Assistant; UC-G14 Business Expansion Scenario Simulator; UC-G16 Camera-Assisted Shelf Stock Estimation

## M16 Integration, Portals & Platform Reliability

**Completed (25):** UC-272 Public REST API with API Keys; UC-273 Outbound Webhooks; UC-276 Backup and Restore; UC-278 Monitoring, Logging and Health; UC-279 Multi-Language UI; UC-391 Local-First Transaction Journal; UC-392 Offline Authentication Policy; UC-393 Encrypted Local Data Management; UC-394 Durable Sync Outbox and Inbox; UC-395 Offline Conflict Resolution Policies; UC-396 Sync Health Dashboard; UC-397 Idempotency Key Management; UC-400 Database Integrity Checks; UC-401 Backup Restore Verification; UC-402 Disaster Recovery Exercises; UC-406 API Rate Limiting; UC-407 Service Health and SLO Monitoring; UC-408 Client-Server Version Compatibility; UC-409 Failed Transaction Recovery; UC-410 Signed Application Updates; UC-412 Manufacturer Integration Framework; UC-416 Accounting System Adapters; UC-417 Government Portal Integration Framework; UC-425 Integration Marketplace and Connector Catalogue; UC-G15 Weighing-Scale Integration

**Pending / partial / blocked (14):**

- **UC-271 UPI and Payment Gateway Integration** - PARTIAL: Built and tested against a SANDBOX reference gateway that passes the same certification a real one must: payment request through a connection (idempotent reference, retries, a timeout leaves it UNKNOWN until the provider is asked...
- **UC-274 Offline POS with Sync** - PARTIAL: Server and client core built and tested: POST /sync/push applies each operation once through the owning module (a sale goes through finalizeInvoice with the device operation id as its idempotency key, so the same checks as online...
- **UC-275 Mobile PWA for Owners and Field Staff** - PARTIAL: Installable app shell: manifest.webmanifest, sw.js (caches the app's own files, never the API, other origins or non-GET; policy in src/offline/sw-policy.js, tested), registered from main.js; the dev server serves both. Not opened...
- **UC-277 Data Import Wizard (Migration)** - PARTIAL: The wizard (/integration/imports/*): the plan lists what can be imported and in which order (customers wait for products unless the person confirms), validate first (nothing written), commit once, every step in a session record,...
- **UC-280 Security Hardening and Data Privacy** - PENDING: Slice 4. Several controls exist elsewhere (rate limit, lockout, RLS, audit, KYC encryption, privacy requests in M08); this use case is the review and the missing pieces (security headers review, dependency policy, pen-test findin...
- **UC-405 Data Retention and Deletion Workflow** - PARTIAL: Retention periods per class with floors and a legal hold (job runs, webhook deliveries, idempotency keys, health samples, integrity runs, API usage, backup records and files), nightly purge; accounting, stock and tax records are...
- **UC-411 Distributor Portal** - PENDING: Slice 4 (S04). Needs the separate partner identity pool decision (S04-OD-01).
- **UC-413 Supplier Portal** - PENDING: Slice 4 (S04).
- **UC-414 B2B Ordering Portal** - PENDING: Slice 4 (S04). Draft order stays DRAFT until an internal approval (S04-OD-02 limits).
- **UC-415 Consent-Based Dealer Stock Visibility** - PENDING: Slice 4 (S04).
- **UC-418 GST Software Adapter Framework** - PARTIAL: gst-offline-json: filing GSTR-1 or GSTR-3B becomes an assisted task with a fixed checklist that points at the existing GST export (offline-tool JSON, CSV); the evidence is the ARN. No GSP or direct filing: that is a tax and comme...
- **UC-419 Product Catalogue Synchronisation** - PARTIAL: Product change feed for devices: GET /sync/pull?entity=products pages by (time with microseconds, id), includes archived products, ends cleanly and shows later changes (tested over HTTP). Inbound manufacturer/supplier feeds are s...
- **UC-G18 Digital Shelf Label Integration** - PARTIAL: ESL gateway and labels (/integration/devices/:id/labels, labels/sync): each pass reads the price in force (M04 price resolution), pushes only labels that do not already show it, compares what the label confirms (MISMATCH is liste...
- **UC-G20 Custom Workflow Builder** - PENDING: Slice 4 (Doc 28). M02 maker-checker approvals are the fixed workflow today.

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
- [ADR 0017 - M13 Reports & Analytics, slice 2 (dashboards, the reports of UC-226..240, saved views, seasons)](adr/0017-m13-reports-slice-2.md) - proposed. Issue #59. Sources: D2906 Reporting & KPI Semantic Layer, Doc 10, UC-223..240, ADR 0016 (slice 1)
- [ADR 0018 - M15 AI & Intelligence, slice 1](adr/0018-m15-ai-intelligence-slice-1.md) - proposed. Branch 72-m15-ai-intelligence. Source: M15 module pack (UC-249..270, UC-371..390), D3301, D3305, an...
- [ADR 0019 - M16 Integration, Portals & Platform Reliability, slice 1 (reliability foundation)](adr/0019-m16-integration-reliability-slice-1.md) - proposed. Branch 76-m16-integration-portals-reliability. Source: M16 module pack (39 use cases), D3401, D3402...
- [ADR 0020 - M16 slice 2: offline work and sync](adr/0020-m16-offline-sync-slice-2.md) - proposed. Branch 76-m16-integration-portals-reliability. Source: UC-274, 275, 391..396, 408, 409, 410, 419; f...
- [ADR 0021 - M16 slice 3: connector framework, payments, feeds, assisted tasks, import wizard, devices](adr/0021-m16-connectors-payments-devices-slice-3.md) - proposed. Branch 76-m16-integration-portals-reliability. Source: D3401, D3402, D3404, D3405, UC-271, 277, 412...

## Conformance register: 44 open or partly mitigated of 75

- **CR-013** (Low) Single package + subpath imports instead of Bun workspaces + Turborepo - Open
- **CR-014** (Low) pg + SQL instead of Drizzle ORM - Open
- **CR-015** (Low) node:test instead of Vitest - Open
- **CR-017** (Medium) Tax is a stub (0); credit tender not supported; no returns/cancellation flows - Partly mitigated: GST is computed (M11 engine), credit tender and returns / credit notes / cancellation exist (ADR 0009...
- **CR-018** (Low) Audit rows carry a per-row hash but no chain - Open
- **CR-019** (Low) Fiscal-year label function uses April–March convention - Open
- **CR-020** (Medium) Costing = weighted average per batch balance row (not per SKU/warehouse across batches) - Open
- **CR-021** (Medium) M01 provisioning has no registered provisioners yet: M02 (roles), M03 (branch/warehouse/series), M10 (chart of accounts, fiscal year) must register t... - Partly mitigated: M02, M03, M04 and M10 (default chart of accounts: D2708 template plus 3020 PROPOSED) provisioners are...
- **CR-022** (Medium) Franchise lifecycle is enforced at the API gate (15 s per-instance cache); Keycloak login / refresh-token revocation (M02) and scheduled-job skipping... - Partly mitigated: M02 revokes IdP sessions on FranchiseSuspended (live-verified); job skipping done in M16 (a suspended...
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
- **CR-80** (Medium) The webhook sender refuses private addresses by resolving the host first, but fetch resolves again, so DNS rebinding is not excluded at the applicati... - Open
- **CR-81** (High) Franchise backup is consistent per table, not across tables, and is built in memory; whole-database backup, WAL archiving and PITR are infrastructure... - Open
- **CR-82** (Low) Job passes (stock, collections, compliance, finance, AI, M16 jobs) run in the API process under CRM_SCHEDULE_MINUTES, now through the M16 runner with... - Open
- **CR-83** (Medium) A sync conflict retried by a manager books the sale under the manager and the retry date; the cashier and the original sale date are kept only on the... - Open
- **CR-84** (Medium) The offline client (IndexedDB adapter, service worker, PIN encryption) is tested only on in-memory stores and pure functions; it has not been run in... - Open
- **CR-86** (Medium) The only payment and shelf-label gateways are in-process SANDBOX simulators; the reference adapters pass certification but no real provider is contra... - Open
- **CR-87** (Medium) Module SQL reads other schemas along edges the DAG forbids and no CR covers: M05 to M02, M07 to M02, M08 to M14, M12 to M04, M15 to M02/M03/M04, M16... - Open

## How to keep this current

1. When a use case moves, edit its row in `docs/modules/Mxx-status.md` (status + what exists / what remains). Add `Mxx-status.md` for a new module (same table shape).
2. Record design choices in a new `docs/adr/` file and gaps in `docs/architecture/conformance-register.md`.
3. Run `npm run docs:progress` (regenerates this file). `npm run verify` fails if you forget.
