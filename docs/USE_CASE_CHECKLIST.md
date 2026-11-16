# AGRO 360 AI - use case checklist (445)

Built 15 Nov 2026 from the documentation pack (`AGRO 360 AI/06_Modules/*/01_Use_Cases.md`, 425 use cases plus the 20 draft UC-G cases) and the status of each use case in the module trackers (`docs/modules/Mxx-status.md`). A ticked box means the tracker says DONE (built and covered by automated tests). **Nothing is accepted**: acceptance needs a named owner (Execution Governance step 6).

| Status      |   Count |
| ----------- | ------: |
| DONE        |     326 |
| PARTIAL     |      72 |
| PENDING     |      13 |
| BLOCKED     |      10 |
| NOT TRACKED |      24 |
| **Total**   | **445** |

NOT TRACKED means no tracker row exists under that use case id (all of M14, and some M07 and M09 ids added after the trackers were written). Several of them look like the same work as a tracked use case under another id; the hint after the title names it. The hint is a reading of the titles, not a status.

## M01 Platform & Franchise Management (24): 13 done, 6 partial, 1 pending, 4 blocked, 0 not tracked

- [x] **UC-001** Create Franchise (New Client Onboarding) (R0) - DONE
- [x] **UC-002** Generate Unique Franchise ID and Code (R0) - DONE
- [ ] **UC-003** Auto-Provision Franchise Defaults (R0) - PARTIAL - Orchestration, leasing, resume and readiness gate done. M02 (identity.defaults) and M03 (org.defaults) provisioners now registered by default and tes...
- [ ] **UC-004** Create Initial Franchise Admin and Send Invite (R0) - PARTIAL - FranchiseCreated + the M02 worker create the IdP account and send the Keycloak invite (verified live for ordinary users). Delivery via M14 channels (...
- [x] **UC-005** List and Search All Franchises (R0) - DONE
- [ ] **UC-006** View Franchise Detail and Health (R0) - PARTIAL - Profile, plan, entitlements, provisioning, audit and now this month's metered usage (invoices, messages, ...) are in the detail (test m01-platform-ex...
- [x] **UC-007** Edit Franchise Profile (Platform Side) (R0) - DONE
- [ ] **UC-008** Suspend and Reactivate Franchise (R0) - PARTIAL - API gate + events done. IdP session revocation on FranchiseSuspended now done (M02 consumer, tested). Job skipping now done (M16 runner: a suspended...
- [x] **UC-009** Terminate Franchise with Data Export (R5) - DONE
- [x] **UC-010** Manage Subscription Plans (R0) - DONE
- [x] **UC-011** Assign Plan and Module Entitlements (R0) - DONE
- [ ] **UC-012** Enforce Usage Limits (R0) - PARTIAL - assertWithinLimit + recordUsage (atomic, concurrency-tested). Wired in the callers: limit.branches (M03), limit.users (M02), limit.skus (M04) and now...
- [ ] **UC-013** Manage Platform Users (R0) - BLOCKED - Needs M02/Keycloak 2FA and break-glass decision (M01-OD-08)
- [x] **UC-014** Support Access to a Franchise (Impersonation) with (R6) - DONE
- [ ] **UC-015** Platform Global Master Data (R0) - BLOCKED - Needs governance of GST rates / crop / restricted-ingredient lists (M01-OD-10) and tax review
- [ ] **UC-016** Global Product Template Catalog (R5) - PENDING - Depends on M04 and UC-015
- [x] **UC-017** Platform Announcements (R6) - DONE
- [x] **UC-018** Platform Audit Log Viewer (R0) - DONE
- [x] **UC-019** Full Franchise Data Export (R5) - DONE
- [ ] **UC-020** Franchise Subscription Billing Records (R6) - BLOCKED - Currency, tax, proration, gateway are commercial/tax decisions
- [ ] **UC-421** Subscription and Contract Billing (R6) - BLOCKED - As UC-020
- [x] **UC-422** Tenant Feature Entitlements (R0) - DONE
- [ ] **UC-423** Usage Metering (R0) - PARTIAL - Idempotent monthly metering for the 3 per-month limits done; invoices are now metered by the sale (UC-012). Remaining: messages are not yet metered b...
- [x] **UC-424** White-Label Branding Configuration (R5) - DONE

## M02 Identity, Access & Security (19): 13 done, 6 partial, 0 pending, 0 blocked, 0 not tracked

- [x] **UC-021** User Login with Franchise Code (R0) - DONE (IdP)
- [x] **UC-022** Logout and Session Revocation (R0) - DONE
- [x] **UC-023** Refresh Token Rotation (R0) - DONE (IdP)
- [ ] **UC-024** Forgot and Reset Password (R0) - PARTIAL / BLOCKED - Keycloak e-mail reset works (SMTP to Mailpit in dev). SMS OTP needs M14 channels; 3 requests/hour policy not configurable in Keycloak without a custo...
- [ ] **UC-025** Change Password and Password Policy (R0) - PARTIAL - Per-franchise policy stored with source floors (8 chars, letters+numbers, last 3), GET/PUT /settings/security. Applying it inside Keycloak per franch...
- [ ] **UC-026** Two-Factor Authentication (TOTP) (R5) - PARTIAL - Admin MFA reset (audited, reason, sessions revoked) and per-role requirement stored. Enrolment/challenge is Keycloak; mandating MFA per franchise rol...
- [x] **UC-027** Manage Franchise Users (R0) - DONE (API)
- [x] **UC-028** Custom Role Management (R0) - DONE (API)
- [x] **UC-029** Permission Matrix (R0) - DONE
- [x] **UC-030** Branch-Level Data Scoping (R0) - DONE
- [x] **UC-031** Active Sessions and Devices (R5) - DONE (API)
- [x] **UC-032** Brute-Force Protection and Lockout (R0) - DONE (IdP + API)
- [ ] **UC-033** User Profile and Preferences (R0) - PARTIAL - GET/PUT /me/preferences (language en/hi/mr with English fallback, date format, theme, printer, default branch, display name). Photo upload pending st...
- [ ] **UC-034** Approval Limits per Role (R0) - PARTIAL - Role limits, maker-checker approvals done. Limits are applied by the owning modules: stock adjustment value (M05), PO value without approval (M06), c...
- [x] **UC-035** Tenant Isolation Enforcement (R0) - DONE (foundation)
- [x] **UC-398** Device Registration and Revocation (R5) - DONE (API)
- [x] **UC-399** Device-Level Permission Management (R8) - DONE (API)
- [x] **UC-403** Security Incident Workflow (R4) - DONE (API)
- [ ] **UC-404** Session and Device Anomaly Monitoring (R4) - PARTIAL - Event ingestion + two rules (many failures from several addresses; token reuse). No automatic feed from Keycloak events yet (needs the Keycloak event...

## M03 Organisation & Configuration (10): 6 done, 4 partial, 0 pending, 0 blocked, 0 not tracked

- [ ] **UC-036** Franchise Company Profile (R0) - PARTIAL - GET/PUT /settings/company: PAN/GSTIN/IFSC validation, GSTIN must embed PAN and state, optimistic lock, history for "new documents only", audit names...
- [ ] **UC-037** Agro Licence Register (R0) - PARTIAL - Register per branch, status chips derived in SQL, categories, checkLicenceForSale / assertLicenceAllowsSale ports with audited override; an expired l...
- [x] **UC-038** Branch (Store) Management (R0) - DONE (API+UI)
- [x] **UC-039** Warehouse (Godown) Management (R0) - DONE (API+UI)
- [x] **UC-040** Financial Year Setup and Locking (R0) - DONE (API+UI)
- [x] **UC-041** Tax Configuration (GST) (R0) - DONE
- [x] **UC-042** Document Number Series (R0) - DONE (API+UI)
- [ ] **UC-043** Print Template Settings (R0) - PARTIAL - Per-type paper (A4/A5/80 mm/58 mm) and field toggles, mandatory-field rule (a tax invoice cannot hide licence numbers), escaped sample-data preview....
- [x] **UC-044** Payment Modes (R0) - DONE (API+UI)
- [ ] **UC-045** General Business Policies (R0) - PARTIAL - Typed settings with defaults, validation, audit, costing method scheduled at FY start; owner decision CR-35: weighted average is the books method. A...

## M04 Product Catalogue & Pricing (30): 20 done, 6 partial, 4 pending, 0 blocked, 0 not tracked

- [x] **UC-046** Product Category Hierarchy (R1) - DONE (API+UI)
- [x] **UC-047** Create Product (SKU) (R1) - DONE (API+UI)
- [x] **UC-048** Edit Product with Change History (R1) - DONE (API+UI)
- [x] **UC-049** Deactivate or Archive Product (R1) - DONE (API+UI)
- [x] **UC-050** Brand and Manufacturer Master (R1) - DONE (API+UI)
- [x] **UC-051** Units of Measure and Conversions (R1) - DONE (API+UI)
- [x] **UC-052** Product Variants and Pack Sizes (R1) - DONE (API+UI)
- [x] **UC-053** HSN and GST Mapping (R1) - DONE
- [x] **UC-054** Technical Composition and Grade (R1) - DONE (API+UI)
- [ ] **UC-055** Batch and Lot Tracking Settings (R1) - PARTIAL - Flags with category defaults; stock receipts refuse a missing batch (BATCH_REQUIRED). The M06 receipt refuses a missing batch (GRN_BATCH_REQUIRED) an...
- [ ] **UC-056** Expiry and Shelf-Life Rules (R1) - PARTIAL - Expiry flag, shelf life, computeExpiry, receipts refuse a batch without expiry (EXPIRY_REQUIRED), expired batches not issued (M05). The M06 receipt c...
- [ ] **UC-057** Pricing and Price Lists (R1) - PARTIAL - Draft/publish/revise/end lists, fixed or percent lines, MRP check, deterministic priceFor (customer > category > default) returning list and revision...
- [x] **UC-058** Branch-Specific Pricing (R5) - DONE
- [ ] **UC-059** Barcode Generation and Label Printing (R1) - PARTIAL - Internal EAN-13 (2-prefix range), manufacturer barcodes validated, unique per franchise, lookup by barcode, label data + SVG symbol and browser print...
- [ ] **UC-060** Product Images and Documents (R5) - PENDING - Needs the storage decision (M02-OD-14)
- [x] **UC-061** Bulk Product Import (R1) - DONE
- [ ] **UC-062** Bulk Product Export (R1) - PARTIAL - Same columns as import, filter-aware, cost only with permission, formula-injection guard, export then re-import = unchanged. Synchronous up to 10,000...
- [ ] **UC-063** Regulated and Restricted Product Flags (R1) - PARTIAL - Regulated type (FERTILIZER/PESTICIDE/SEED/NONE), flags, banned/sale-blocked. Sales refuses non-sellable products and checks the M03 licence for the r...
- [x] **UC-064** Subsidized Fertilizer Configuration (R5) - DONE
- [x] **UC-065** Crop-Product Mapping (R5) - DONE
- [ ] **UC-288** Customer-Specific Price Lists (R5) - PENDING - Needs M08; assignments already support customer ids
- [x] **UC-289** Wholesale and Retail Price Tiers (R5) - DONE
- [x] **UC-290** Product Bundles and Kits (R5) - DONE
- [x] **UC-318** Fertilizer Grade and Nutrient Attributes (R5) - DONE
- [x] **UC-319** Seed Variety and Crop Attributes (R5) - DONE
- [x] **UC-320** Pesticide Active Ingredient and Classification (R5) - DONE
- [ ] **UC-321** Safety Data Sheet (SDS) Records (R5) - PENDING - Needs storage decision
- [x] **UC-322** Product Label and Instruction Versioning (R5) - DONE
- [x] **UC-334** Product Substitution Compatibility Constraints (R5) - DONE
- [ ] **UC-G03** Competitor Price Capture and Comparison (R6) - PENDING - Draft use case, not approved

## M05 Inventory, Batch & Warehouse (42): 32 done, 7 partial, 2 pending, 1 blocked, 0 not tracked

- [x] **UC-066** Opening Stock Entry (R1) - DONE
- [x] **UC-067** Stock Ledger (Movement Journal) (R1) - DONE
- [x] **UC-068** Stock Inquiry by Branch, Warehouse and Batch (R1) - DONE
- [ ] **UC-069** FEFO Batch Selection (R1) - PARTIAL - One allocator (expiry first, expired/blocked skipped, split across batches) used by sales, transfers, write-offs; batch picker GET /inventory/batches...
- [ ] **UC-070** Stock Adjustment with Approval (R1) - PARTIAL - Create / submit / approve / reject / cancel; reason mandatory; approver differs from creator and must be within their own limit; movements + journal...
- [x] **UC-071** Intra-Branch Warehouse Transfer (R1) - DONE
- [x] **UC-072** Inter-Branch Stock Transfer (R5) - DONE
- [x] **UC-073** Physical Stock Count (R5) - DONE
- [x] **UC-074** Count Variance Approval and Posting (R5) - DONE
- [x] **UC-075** Reorder Levels (R1) - DONE
- [ ] **UC-076** Low Stock Alerts (R1) - PARTIAL - One open alert per product and branch (DB unique index), opens in the sale / receipt transaction, closes itself, GET /alerts?type=LOW_STOCK, event Lo...
- [ ] **UC-077** Near-Expiry Alerts (R1) - PARTIAL - Window from inventory.near_expiry_days (default 60), zero-stock batches ignored, value at risk from batch cost, suggested actions, event BatchNearExp...
- [ ] **UC-078** Expired Stock Quarantine (R1) - PARTIAL - Job marks expired batches; block, release (admin permission), extension request approved by a different user; expired stock moves to quarantine and i...
- [x] **UC-079** Stock Valuation (R1) - DONE
- [x] **UC-080** Damaged and Return-to-Vendor Stock (R5) - DONE
- [ ] **UC-081** Negative Stock Prevention (R1) - PARTIAL - Strict mode is enforced by an atomic guard plus a database CHECK, with the available quantity in the error; parallel race test. The allow-negative mo...
- [x] **UC-082** Stock Reservation (R5) - DONE
- [x] **UC-083** Serial Number Tracking (R6) - DONE
- [x] **UC-084** Item Movement History (R1) - DONE
- [x] **UC-085** Slow-Moving and Dead Stock Analysis (R6) - DONE
- [x] **UC-086** Stock Aging Report (R6) - DONE
- [x] **UC-087** Goods in Transit Tracking (R5) - DONE
- [x] **UC-088** Stock Freeze During Audit (R6) - DONE
- [x] **UC-089** Barcode Scanning in Stock Operations (R5) - DONE
- [x] **UC-090** Inventory to Accounts Reconciliation (R5) - DONE (API)
- [x] **UC-299** Stock Reservation and Allocation (R5) - DONE
- [x] **UC-300** In-Transit Stock Management (R5) - DONE
- [ ] **UC-302** Reorder Point Calculation (R1) - PARTIAL - GET /inventory/reorder-suggestion: demand per day from SALE_ISSUE x (lead time + safety days), a suggestion only (M05-OD-04). The lead time now comes...
- [x] **UC-303** Safety Stock Policy Management (R5) - DONE
- [x] **UC-304** Economic Order Quantity and Lot Sizing (R5) - DONE
- [x] **UC-306** Inventory Valuation Method Configuration (R1) - DONE
- [ ] **UC-307** Negative-Stock Policy Management (R1) - BLOCKED - Needs the owner's decision on classes and period (D2705-OD-04 / M05-OD-06); stock stays blocked until then (CR-36)
- [x] **UC-308** Stock Movement Genealogy (R5) - DONE
- [x] **UC-309** Inventory Ageing Buckets (R5) - DONE
- [x] **UC-310** Stock Discrepancy Investigation (R5) - DONE
- [x] **UC-312** Reservation Expiry Management (R5) - DONE
- [x] **UC-313** Stock Transfer Approval Matrix (R5) - DONE
- [x] **UC-314** Warehouse Capacity Management (R5) - DONE
- [x] **UC-315** Cycle-Count Scheduling (R5) - DONE
- [x] **UC-G06** Loading and Unloading Record (R6) - DONE
- [ ] **UC-G17** RFID Tag Tracking for Warehouse Items (R8) - PENDING - Draft use case, not approved
- [ ] **UC-G19** IoT Temperature and Humidity Monitoring (R8) - PENDING - Draft use case, not approved

## M06 Procurement & Suppliers (28): 28 done, 0 partial, 0 pending, 0 blocked, 0 not tracked

- [x] **UC-091** Supplier Master (R2) - DONE (API+UI)
- [x] **UC-092** Supplier Contacts and Bank Details (R2) - DONE
- [x] **UC-093** Purchase Requisition (R5) - DONE
- [x] **UC-094** Requisition Approval (R5) - DONE
- [x] **UC-095** Create Purchase Order (R2) - DONE (API+UI)
- [x] **UC-096** PO Approval by Value (R2) - DONE (API+UI)
- [x] **UC-097** Send PO to Supplier (R5) - DONE
- [x] **UC-098** Goods Receipt Note (GRN) (R2) - DONE (API+UI)
- [x] **UC-099** Partial Receipt and Backorders (R2) - DONE (API+UI)
- [x] **UC-100** Quality Check and Rejection at Receipt (R5) - DONE
- [x] **UC-101** Purchase Bill Entry with 3-Way Match (R2) - DONE (API+UI)
- [x] **UC-102** Direct Purchase Without PO (R2) - DONE (API+UI)
- [x] **UC-103** Purchase Return and Debit Note (R2) - DONE
- [x] **UC-104** Supplier Payments (R2) - DONE
- [x] **UC-105** Supplier Ledger and Outstanding (R2) - DONE
- [x] **UC-106** Company Schemes and Claims Tracking (R5) - DONE
- [x] **UC-107** Landed Cost Allocation (R5) - DONE
- [x] **UC-108** Purchase Price History (R2) - DONE (API)
- [x] **UC-109** Supplier Performance Rating (R6) - DONE
- [x] **UC-110** Purchase Register (R2) - DONE
- [x] **UC-296** Goods Receipt Note (GRN) Management (R2) - DONE
- [x] **UC-297** PO-GRN-Invoice Three-Way Matching (R2) - DONE (API+UI)
- [x] **UC-298** Supplier Return Settlement (R2) - DONE
- [x] **UC-301** Supplier Lead-Time History (R5) - DONE
- [x] **UC-305** Landed-Cost Allocation (R5) - DONE
- [x] **UC-311** Shortage and Damage Claims (R5) - DONE
- [x] **UC-G04** Supplier Quotation Request (RFQ) and Quote Capture (R5) - DONE
- [x] **UC-G05** Quotation Comparison and Award (R5) - DONE

## M07 Sales, POS & Billing (43): 17 done, 11 partial, 0 pending, 2 blocked, 13 not tracked

- [x] **UC-111** POS Billing Screen (R3) - DONE (API+UI)
- [x] **UC-112** Customer Selection and Quick Add at POS (R3) - DONE (API+UI)
- [ ] **UC-113** Batch Auto-Selection at POS (R3) - PARTIAL - FEFO allocation (M05) is automatic, expired / quarantined batches are never sold, a line splits over batches and shows batch + expiry on the invoice....
- [ ] **UC-114** Discounts Within Limits (R3) - PARTIAL - Line discount (percent or amount) and bill discount (shared over the lines by value, exact to the paisa) checked against the role limits line_discoun...
- [ ] **UC-115** Promotional Schemes and Offers (R5) - PARTIAL - Schemes (percent or rupee off a product from a minimum quantity, within dates) made by one person and activated by another, ended; POST /sales/promot...
- [x] **UC-116** Split and Multi-Mode Payment (R3) - DONE (API+UI)
- [ ] **UC-117** Credit Sale with Limit Check (R3) - PARTIAL - Limit, hold and active status checked under a per-customer lock (parallel bills cannot both pass); due date from the customer terms or the franchise...
- [x] **UC-118** GST Tax Invoice Generation (R3) - DONE (API)
- [ ] **UC-119** Bill of Supply and Mixed Taxability (R3) - PARTIAL - Composition dealer (no tax can be charged) or an invoice whose lines are all exempt / nil / non-GST gets a BILL_OF_SUPPLY from its own series. Mixed...
- [ ] **UC-120** Print and Share Invoice (R3) - PARTIAL - Print-ready HTML (A4 or 80 mm) with GST split, HSN, batch / expiry, licence numbers and amount in words; a reprint is marked DUPLICATE COPY (print lo...
- [x] **UC-121** Hold and Resume Bill (R3) - DONE (API+UI)
- [x] **UC-122** Quotation (Estimate) (R5) - DONE
- [x] **UC-123** Sales Order and Seasonal Booking (R5) - DONE
- [x] **UC-124** Advance Receipt Against Booking (R5) - DONE
- [x] **UC-125** Convert Quotation or Order to Invoice (R5) - DONE
- [x] **UC-126** Delivery Challan and Delivery Tracking (R5) - DONE
- [ ] **UC-127** Sales Return and Credit Note (R3) - PARTIAL - Against a finalized invoice: quantity <= sold - returned; revenue and tax reversed at the original line values (exact slices; returns add up to the i...
- [ ] **UC-128** Invoice Cancellation (R3) - PARTIAL - Mandatory reason; stock back at cost, all journals reversed by new journals (today, or the invoice date when cancel_on_original_date and the period i...
- [ ] **UC-129** Regulated Product Sale Validation (R3) - PARTIAL - M11 assertSaleCompliance before stock moves: sellable / not banned (M04), valid branch licence per regulated category (M03; Franchise Admin override...
- [x] **UC-130** Subsidized Fertilizer Sale Record (R5) - DONE
- [x] **UC-131** Shift and Cash Drawer Open and Close (R3) - DONE (API+UI)
- [x] **UC-132** Day-End Closing (R5) - DONE (API+UI)
- [ ] **UC-133** Price Override With Approval (R3) - PARTIAL - A typed price that differs from the resolved one needs sales.price.override, never above MRP (existing rule), a cut beyond price_override_pct needs ....
- [x] **UC-134** Loyalty Points Earning (R6) - DONE
- [x] **UC-135** Loyalty Points Redemption (R6) - DONE (API)
- [ ] **UC-136** Wholesale and Dealer (B2B) Sale (R3) - PARTIAL - wholesale: true needs sales.wholesale and a customer with a valid GSTIN (B2B_GSTIN_REQUIRED, checksum verified); buyer GSTIN and place of supply on t...
- [ ] **UC-137** E-Invoice (IRN) Generation (R7) - BLOCKED - Needs the GSP / IRP provider, franchise credentials storage and the commercial decision; not started
- [ ] **UC-138** E-Way Bill Generation (R7) - BLOCKED - Needs the GSP provider and thresholds; not started
- [x] **UC-139** Sales Register and Day Book (R3) - DONE (API+UI)
- [x] **UC-140** Rule-Based Cross-Sell Suggestions at POS (R5) - DONE
- [ ] **UC-281** Quotation Management (R5) - NOT TRACKED (see UC-122)
- [ ] **UC-282** Sales Order Management (R5) - NOT TRACKED (see UC-123)
- [ ] **UC-283** Partial Order Fulfilment (R5) - NOT TRACKED (see UC-125)
- [ ] **UC-284** Delivery and Invoice Separation (R5) - NOT TRACKED (see UC-126)
- [ ] **UC-285** Sales Return Management (R3) - NOT TRACKED (see UC-127)
- [ ] **UC-286** Sales Exchange Workflow (R5) - NOT TRACKED
- [ ] **UC-287** Credit and Debit Note Management (R3) - NOT TRACKED (see UC-127)
- [ ] **UC-291** Discount Approval Matrix (R3) - NOT TRACKED (see UC-114, UC-133)
- [ ] **UC-292** Cash Drawer Opening and Closing (R3) - NOT TRACKED (see UC-131)
- [ ] **UC-293** Till Reconciliation (R5) - NOT TRACKED (see UC-131, UC-132)
- [ ] **UC-294** Transaction Reversal with Reason (R3) - NOT TRACKED (see UC-128)
- [ ] **UC-G02** Discount Impact Simulation (R6) - NOT TRACKED
- [ ] **UC-G07** Delivery Route Planning and Vehicle Assignment (R6) - NOT TRACKED

## M08 Customer, Farmer & Crop Planning (35): 30 done, 5 partial, 0 pending, 0 blocked, 0 not tracked

- [x] **UC-141** Farmer and Customer Registration (R3) - DONE (API+UI)
- [x] **UC-142** Farm Profile (R5) - DONE (API+UI)
- [x] **UC-143** Seasonal Crop Plan (R5) - DONE (API+UI)
- [x] **UC-144** Customer Categories (R3) - DONE (API+UI)
- [ ] **UC-145** Customer 360 View (R3) - PARTIAL - Land, current crops, purchases by season, credit and aging, complaints, interactions, service cases, follow-ups, applications, bookings, household, l...
- [ ] **UC-146** Customer KYC Documents (R6) - PARTIAL - AES-256-GCM encrypted in the database (needs KYC_ENCRYPTION_KEY, else 503), number masked, every view and refused view logged, expiry shown. Object s...
- [x] **UC-147** Consent Management (R5) - DONE (API+UI)
- [x] **UC-148** Customer Purchase History (R3) - DONE (API+UI)
- [x] **UC-149** Interaction and Field Visit Log (R6) - DONE (API+UI)
- [x] **UC-150** Customer Complaints and Feedback (R6) - DONE (API+UI)
- [x] **UC-151** Complaint Resolution Workflow (R6) - DONE (API+UI)
- [x] **UC-152** Farmer Groups and FPOs (R6) - DONE(API+UI)
- [x] **UC-153** Bulk Customer Import (R3) - DONE (API+UI)
- [x] **UC-154** Duplicate Detection and Merge (R5) - DONE (API+UI)
- [x] **UC-155** Greetings and Occasion Messages (R6) - DONE
- [x] **UC-156** Rule-Based Customer Segmentation (R6) - DONE (API+UI)
- [x] **UC-157** Village and Territory Master (R5) - DONE (API+UI)
- [x] **UC-158** Field Officer Assignment (R6) - DONE (API+UI)
- [ ] **UC-159** Customer Self-Service Portal (R8) - PARTIAL - Mobile OTP (HMAC, five tries, rate limited), session bound to one customer of one franchise, invoices, ledger, outstanding, loyalty, crops, UPI pay l...
- [x] **UC-160** Customer Data Deletion and Anonymization (R6) - DONE (API+UI)
- [x] **UC-336** Farmer Household and Contact Relationships (R6) - DONE (API+UI)
- [x] **UC-337** Multiple Land Parcel Management (R6) - DONE (API+UI)
- [x] **UC-338** Multiple Farm Management (R6) - DONE (API+UI)
- [x] **UC-339** Crop-Cycle History Management (R6) - DONE (API+UI)
- [x] **UC-340** Crop Input Application History (R6) - DONE (API+UI)
- [x] **UC-341** Seasonal Purchase Plan Management (R6) - DONE (API+UI)
- [ ] **UC-342** Agronomist and Service Case History (R6) - PARTIAL - Cases with advice that must name its source, earlier advice shown first. No knowledge base, so no suggested advice.
- [x] **UC-343** Expert Consultation Booking (R6) - DONE (API+UI)
- [x] **UC-344** Farmer Grievance Resolution SLA (R6) - DONE
- [ ] **UC-345** Farmer Loyalty Tier Management (R6) - PARTIAL - Tier ladder rules, grace period, a customer sees why, append-only points ledger, tier migration report, and purchase points added by the recompute (1...
- [x] **UC-346** Consent and Data-Purpose Registry (R5) - DONE
- [x] **UC-347** Communication Preference Centre (R6) - DONE (API+UI)
- [x] **UC-348** Cooperative and Group Accounts (R6) - DONE
- [x] **UC-350** Farmer Retention and Engagement Cohorts (R6) - DONE (API+UI)
- [x] **UC-G01** Local Agricultural Event Calendar (R6) - DONE (API+UI)

## M09 Credit & Collections (18): 15 done, 0 partial, 0 pending, 0 blocked, 3 not tracked

- [x] **UC-161** Credit Limit Setup (R4) - DONE (API+UI)
- [x] **UC-162** Credit Terms and Harvest-Linked Due Dates (R4) - DONE (API+UI)
- [x] **UC-163** Overdue Interest (R5) - DONE (API+UI)
- [x] **UC-164** Receive Customer Payment (R4) - DONE (API+UI)
- [x] **UC-165** Payment Allocation (R4) - DONE (API+UI)
- [x] **UC-166** Customer Ledger and Statement (R4) - DONE
- [x] **UC-167** Receivables Aging Report (R4) - DONE (API+UI)
- [x] **UC-168** Automated Collection Reminders (R5) - DONE
- [x] **UC-169** Collection Follow-Up Tasks (R5) - DONE (API+UI)
- [x] **UC-170** Promise-to-Pay Tracking (R5) - DONE (API+UI)
- [x] **UC-171** Cheque Management (R5) - DONE (API+UI)
- [x] **UC-172** Credit Hold on Overdue (R5) - DONE (API+UI)
- [x] **UC-173** Bad Debt Write-Off (R6) - DONE (API+UI)
- [x] **UC-174** Guarantor Records (R6) - DONE (API+UI)
- [x] **UC-175** Settlement Discount (R6) - DONE (API+UI)
- [ ] **UC-295** Customer Advance Management (R5) - NOT TRACKED (see UC-164, UC-124)
- [ ] **UC-349** Credit Assessment Evidence Management (R5) - NOT TRACKED
- [ ] **UC-357** Payment Allocation Management (R4) - NOT TRACKED (see UC-165)

## M10 Accounting & Finance (44): 40 done, 4 partial, 0 pending, 0 blocked, 0 not tracked

- [x] **UC-176** Chart of Accounts (R3) - DONE (API+UI)
- [x] **UC-177** Ledger Account Management (R3) - DONE
- [ ] **UC-178** Auto Posting from Sales (R3) - PARTIAL - Posting itself is built by M07 (receivable or cash / bank by tender, sales, output tax, round-off, COGS, discount; returns and cancellations reverse...
- [x] **UC-179** Auto Posting from Purchases (R3) - DONE
- [x] **UC-180** Auto Posting from Receipts and Payments (R3) - DONE
- [x] **UC-181** Auto Posting from Inventory Events (R3) - DONE
- [x] **UC-182** Manual Journal Voucher (R3) - DONE (API+UI)
- [ ] **UC-183** Payment and Receipt Vouchers (General) (R3) - PARTIAL - Payment (expense accounts debited, cash / bank credited) and receipt vouchers with several items, cost centres, a bill / slip reference (required abo...
- [x] **UC-184** Contra Voucher (R3) - DONE (API+UI)
- [x] **UC-185** Expense Management (R5) - DONE (API+UI)
- [x] **UC-186** Bank Account Management (R3) - DONE (API+UI)
- [x] **UC-187** Bank Reconciliation (R5) - DONE (API+UI)
- [x] **UC-188** Cash Book and Bank Book (R3) - DONE (API+UI)
- [x] **UC-189** Day Book (R3) - DONE (API+UI)
- [x] **UC-190** Trial Balance (R3) - DONE
- [x] **UC-191** Profit and Loss Statement (R3) - DONE (API+UI)
- [x] **UC-192** Balance Sheet (R3) - DONE (API+UI)
- [x] **UC-193** General Ledger Report (R3) - DONE (API+UI)
- [x] **UC-194** Cost Centres (Branch Accounting) (R3) - DONE (API+UI)
- [x] **UC-195** Period Locking (R3) - DONE (API+UI)
- [ ] **UC-196** Year-End Closing (R5) - PARTIAL - Checks (last month open, no draft vouchers or expenses, books balance; warnings for open serious exceptions, open bank lines, earlier years), ONE clo...
- [x] **UC-197** Reversal of Finalized Documents (R3) - DONE (API+UI)
- [x] **UC-198** Petty Cash (R5) - DONE (API+UI)
- [x] **UC-199** Branch-Wise Profit and Loss (R5) - DONE (API+UI)
- [ ] **UC-200** Accounting Export (Tally and Generic) (R6) - PARTIAL - Account mapping to the accountant's ledger names; journals of any period as generic CSV or Tally import XML (debits as negative deemed-positive entri...
- [x] **UC-351** Double-Entry Journal Engine (R3) - DONE
- [x] **UC-352** Chart of Accounts Management (R3) - DONE (API+UI)
- [x] **UC-353** General Ledger Inquiry (R3) - DONE (API+UI)
- [x] **UC-354** Journal Voucher Management (R3) - DONE (API+UI)
- [x] **UC-355** Accounts Receivable and Payable Ageing (R4) - DONE (API+UI)
- [x] **UC-356** Credit and Debit Adjustments (R5) - DONE (API)
- [x] **UC-358** Bank Statement Import (R5) - DONE (API+UI)
- [x] **UC-359** Bank Reconciliation Suggestions (R5) - DONE (API+UI)
- [x] **UC-360** Tax Liability Reconciliation (R5) - DONE
- [x] **UC-361** Cash-Flow Actual and Forecast (R5) - DONE
- [x] **UC-362** Working Capital Analysis (R5) - DONE (API+UI)
- [x] **UC-363** Branch Financial Consolidation (R5) - DONE (API+UI)
- [x] **UC-364** Accounting Period Close and Lock (R3) - DONE (API+UI)
- [x] **UC-365** Immutable Financial Audit Trail (R0) - DONE
- [x] **UC-366** Budget Management (R5) - DONE (API+UI)
- [x] **UC-367** Expense Approval Workflow (R5) - DONE (API+UI)
- [x] **UC-368** Financial Exception Queue (R5) - DONE
- [x] **UC-369** Accounting Export Mapping (R6) - DONE (API+UI)
- [x] **UC-370** Intercompany Transaction Management (R5) - DONE (API+UI)

## M11 Tax & Agri Compliance (26): 16 done, 10 partial, 0 pending, 0 blocked, 0 not tracked

- [x] **UC-201** GSTR-1 Data Preparation (R5) - DONE (API)
- [x] **UC-202** GSTR-3B Summary (R5) - DONE (API)
- [x] **UC-203** HSN Summary Report (R5) - DONE (API)
- [x] **UC-204** Input Tax Credit Register (R5) - DONE (API)
- [ ] **UC-205** Reverse Charge Handling (R6) - PARTIAL - Reverse-charge rules as data (unregistered supplier, one supplier, one category), self-invoice series SI-, entry per bill, liability in GSTR-3B 3.1(d...
- [x] **UC-206** TDS and TCS Configuration (R6) - DONE
- [x] **UC-207** Licence-Based Sale Enforcement (R4) - DONE
- [x] **UC-208** Pesticide Sale and Stock Register (R5) - DONE
- [x] **UC-209** Fertilizer Stock and Sale Register (R5) - DONE
- [x] **UC-210** Seed Lot Register (R5) - DONE
- [x] **UC-211** Banned and Restricted Ingredient Management (R5) - DONE
- [ ] **UC-212** Compliance Document Vault and Audit Export (R6) - PARTIAL - Document register with expiry, legal hold, access log, alerts at the configured lead times (run by the scheduler), renewal tasks, evidence packs as a...
- [x] **UC-316** Product Registration Status Management (R5) - DONE
- [x] **UC-317** Manufacturer and Dealer Authorisation Evidence (R5) - DONE
- [ ] **UC-323** Product Recall Notice Management (R5) - PARTIAL - Recall with scope (product / batch), amend with a note, found / on hand / sold / quarantined / returned / unresolved (tested), customers masked unles...
- [ ] **UC-324** Supplier-to-Customer Batch Traceability (R5) - PARTIAL - Batch trace from receipt through movements to sales and returns, customers masked by permission, reconciles to the stock movements (tested). Farm app...
- [ ] **UC-325** Product Complaint and Incident Case Management (R5) - PARTIAL - Cases with events, triage, escalation, decision; repeated incidents on a batch raise an alert event. Links to claims are free text
- [x] **UC-326** Product Sample and Inspection Workflow (R5) - DONE
- [x] **UC-327** Contamination and Quarantine Handling (R1) - DONE
- [ ] **UC-328** Regulatory Document Expiry Management (R0) - PARTIAL - One register across documents, registrations, authorisations and branch licences with alerts and renewal tasks. The alert job now runs on the schedul...
- [x] **UC-329** Jurisdiction-Specific Rule Configuration (R5) - DONE
- [x] **UC-330** Restricted Transaction Validation (R1) - DONE
- [ ] **UC-331** Regulator Report Template Management (R5) - PARTIAL - Templates over fixed register sources with column choice, versions, approval by a different person, generated runs frozen with a checksum, CSV. Locki...
- [ ] **UC-332** Product Authenticity and Provenance Evidence (R5) - PARTIAL - Checks VERIFIED / FAILED / UNVERIFIABLE with an evidence reference; FAILED opens a quarantine case. No manufacturer service adapter
- [ ] **UC-333** Agricultural Safety Incident Reporting (R5) - PARTIAL - Incident with counts only (no names or health details), follow-ups, external report reference, recall-considered flag, reads audited. No scheduled re...
- [ ] **UC-335** Regulatory Compliance Evidence Pack (R6) - PARTIAL - Pack of register files for a scope, frozen with a checksum manifest, ZIP download. Same file-storage limit as UC-212

## M12 Workforce & Payroll (10): 10 done, 0 partial, 0 pending, 0 blocked, 0 not tracked

- [x] **UC-213** Employee Master (R6) - DONE
- [x] **UC-214** Attendance with Mobile Check-In (R6) - DONE
- [x] **UC-215** Leave Management (R6) - DONE
- [x] **UC-216** Salary Structure (R6) - DONE
- [x] **UC-217** Monthly Payroll Processing (R6) - DONE
- [x] **UC-218** Salary Payment and Payslips (R6) - DONE
- [x] **UC-219** Sales Commission and Incentives (R6) - DONE
- [x] **UC-220** Field Staff Visit Tracking (R6) - DONE
- [x] **UC-221** Employee Advances and Recovery (R6) - DONE
- [x] **UC-222** Staff Performance Report (R6) - DONE

## M13 Reports & Analytics (20): 12 done, 5 partial, 0 pending, 3 blocked, 0 not tracked

- [x] **UC-223** Franchise Owner Dashboard (R5) - DONE
- [ ] **UC-224** Branch Manager Dashboard (R5) - PARTIAL - GET /reports/dashboard/branch: today's sales and bills against yesterday, sales by hour, open POS shifts, approvals waiting, payment promises due, lo...
- [ ] **UC-225** Platform Super Admin Dashboard (R5) - PARTIAL - GET /platform/dashboard (platform token only): franchises by status, growth, plans in use, usage this month, franchises with set-up problems, newest...
- [x] **UC-226** Sales Analysis Reports (R5) - DONE
- [x] **UC-227** Purchase Analysis Reports (R5) - DONE
- [x] **UC-228** Inventory Reports (R4) - DONE
- [x] **UC-229** Product Profitability (R5) - DONE
- [x] **UC-230** Collection Efficiency (R5) - DONE
- [x] **UC-231** Seasonal Comparison Report (R5) - DONE
- [x] **UC-232** Tax Summary Reports (R5) - DONE
- [x] **UC-233** Custom Report Builder (Saved Views) (R6) - DONE
- [ ] **UC-234** Scheduled Report Delivery (R6) - BLOCKED - A schedule that never delivers would mislead, so none is stored. Needs M16 scheduled jobs and an M14 e-mail / WhatsApp channel to staff (the M14 outb...
- [ ] **UC-235** Report Export (R4) - PARTIAL - Every report answers ?format=csv (byte-order mark for Hindi and Marathi, formula-injection guard), ?format=xlsx (a real Excel file built without a li...
- [ ] **UC-236** Audit Trail Report (R5) - PARTIAL - GET /reports/audit (needs identity.security.manage): filter by user, action, record type, outcome and dates, summary by area with failures, CSV; repo...
- [x] **UC-237** Expiry and Damage Loss Report (R5) - DONE
- [ ] **UC-238** Staff Productivity Report (R6) - PARTIAL - GET /reports/staff/productivity: bills, sales, average bill, discount %, returns, voided bills, shift hours and bills per hour per cashier. Remaining...
- [x] **UC-239** Customer Analytics Report (R6) - DONE
- [x] **UC-240** Cross-Branch Comparison (R5) - DONE
- [ ] **UC-420** Multi-Entity Analytics (R5) - BLOCKED - Proposed feature; needs the multi-entity model decision
- [ ] **UC-G08** Transportation Cost Analysis (R6) - BLOCKED - Draft, unapproved gap-closure use case; needs the transport cost data model and an owner decision

## M14 Communications & Notifications (8): 0 done, 0 partial, 0 pending, 0 blocked, 8 not tracked

- [ ] **UC-241** Message Template Management (R6) - NOT TRACKED
- [ ] **UC-242** SMS Gateway Integration (R6) - NOT TRACKED
- [ ] **UC-243** WhatsApp Business Integration (R6) - NOT TRACKED
- [ ] **UC-244** Email Integration (R4) - NOT TRACKED
- [ ] **UC-245** In-App Notification Center (R4) - NOT TRACKED
- [ ] **UC-246** Configurable Event Alerts (R5) - NOT TRACKED
- [ ] **UC-247** Bulk Campaign Messaging (R6) - NOT TRACKED
- [ ] **UC-248** Delivery Logs and Opt-Out Handling (R6) - NOT TRACKED

## M15 AI & Intelligence (49): 49 done, 0 partial, 0 pending, 0 blocked, 0 not tracked

- [x] **UC-249** AI Business Assistant (Chat) (R7) - DONE
- [x] **UC-250** Natural-Language Report Generation (R7) - DONE
- [x] **UC-251** Demand Forecasting per SKU and Branch (R7) - DONE
- [x] **UC-252** Seasonal Demand Planning (R7) - DONE
- [x] **UC-253** AI Reorder Suggestions (R7) - DONE
- [x] **UC-254** Pest and Disease Identification from Photo (R7) - DONE
- [x] **UC-255** Product Recommendation for Identified Problem (R7) - DONE
- [x] **UC-256** Crop Advisory Generation (R7) - DONE
- [x] **UC-257** Weather-Based Alerts (R7) - DONE
- [x] **UC-258** Customer Credit Risk Scoring (R7) - DONE
- [x] **UC-259** Collection Prioritization (R7) - DONE
- [x] **UC-260** Inactive and Churn-Risk Customer Detection (R7) - DONE
- [x] **UC-261** Transaction Anomaly Detection (R7) - DONE
- [x] **UC-262** Pricing Suggestions (R7) - DONE
- [x] **UC-263** Expiry Risk and Liquidation Suggestions (R7) - DONE
- [x] **UC-264** Smart Multilingual Product Search (R5) - DONE
- [x] **UC-265** Voice Input for Billing and Search (R8) - DONE
- [x] **UC-266** Supplier Invoice OCR to Draft Bill (R7) - DONE
- [x] **UC-267** AI Marketing Message Drafts (R7) - DONE
- [x] **UC-268** Weekly AI Business Insights (R7) - DONE
- [x] **UC-269** AI Action Authorization and Audit (R7) - DONE
- [x] **UC-270** AI Governance, Quotas and Evaluation (R7) - DONE
- [x] **UC-371** Daily Exception Digest (R7) - DONE
- [x] **UC-372** Forecast Explainability (R7) - DONE
- [x] **UC-373** Forecast Accuracy Dashboard (R7) - DONE
- [x] **UC-374** Model Drift Detection (R7) - DONE
- [x] **UC-375** Seasonal Anomaly Detection (R7) - DONE
- [x] **UC-376** Supplier Price Anomaly Detection (R7) - DONE
- [x] **UC-377** Cash-Flow Risk Alerts (R7) - DONE
- [x] **UC-378** Procurement Budget Scenario Analysis (R7) - DONE
- [x] **UC-379** Natural-Language Report Drafting (R7) - DONE
- [x] **UC-380** Natural-Language Report Filters (R7) - DONE
- [x] **UC-381** Data-Quality Scoring (R7) - DONE
- [x] **UC-382** Recommendation Feedback Capture (R7) - DONE
- [x] **UC-383** Human Approval Policy Management (R7) - DONE
- [x] **UC-384** Action Simulation and Dry-Run (R7) - DONE
- [x] **UC-385** Enterprise Risk Register (R7) - DONE
- [x] **UC-386** Cross-Branch Intelligence (R7) - DONE
- [x] **UC-387** Model Champion-Challenger Comparison (R7) - DONE
- [x] **UC-388** Recommendation Outcome Tracking (R7) - DONE
- [x] **UC-389** Anomaly Investigation Workspace (R7) - DONE
- [x] **UC-390** AI Decision Provenance and Audit (R7) - DONE
- [x] **UC-G09** Product Label Scan to Draft Attributes (R7) - DONE
- [x] **UC-G10** Document Classification (R7) - DONE
- [x] **UC-G11** Village Demand Model and Purchasing-Power Trends (R8) - DONE
- [x] **UC-G12** Crop Distribution Heatmap and Predicted Shortage Map (R8) - DONE
- [x] **UC-G13** Staff Training Assistant (R8) - DONE
- [x] **UC-G14** Business Expansion Scenario Simulator (R8) - DONE
- [x] **UC-G16** Camera-Assisted Shelf Stock Estimation (R8) - DONE

## M16 Integration, Portals & Platform Reliability (39): 25 done, 8 partial, 6 pending, 0 blocked, 0 not tracked

- [ ] **UC-271** UPI and Payment Gateway Integration (R8) - PARTIAL - Built and tested against a SANDBOX reference gateway that passes the same certification a real one must: payment request through a connection (idempo...
- [x] **UC-272** Public REST API with API Keys (R8) - DONE
- [x] **UC-273** Outbound Webhooks (R8) - DONE
- [ ] **UC-274** Offline POS with Sync (R8) - PARTIAL - Server and client core built and tested: POST /sync/push applies each operation once through the owning module (a sale goes through finalizeInvoice w...
- [ ] **UC-275** Mobile PWA for Owners and Field Staff (R8) - PARTIAL - Installable app shell: manifest.webmanifest, sw.js (caches the app's own files, never the API, other origins or non-GET; policy in src/offline/sw-pol...
- [x] **UC-276** Backup and Restore (R8) - DONE
- [ ] **UC-277** Data Import Wizard (Migration) (R5) - PARTIAL - The wizard (/integration/imports/*): the plan lists what can be imported and in which order (customers wait for products unless the person confirms),...
- [x] **UC-278** Monitoring, Logging and Health (R4) - DONE
- [x] **UC-279** Multi-Language UI (R5) - DONE
- [ ] **UC-280** Security Hardening and Data Privacy (R8) - PENDING - Slice 4. Several controls exist elsewhere (rate limit, lockout, RLS, audit, KYC encryption, privacy requests in M08); this use case is the review and...
- [x] **UC-391** Local-First Transaction Journal (R8) - DONE
- [x] **UC-392** Offline Authentication Policy (R8) - DONE
- [x] **UC-393** Encrypted Local Data Management (R8) - DONE
- [x] **UC-394** Durable Sync Outbox and Inbox (R8) - DONE
- [x] **UC-395** Offline Conflict Resolution Policies (R8) - DONE
- [x] **UC-396** Sync Health Dashboard (R8) - DONE
- [x] **UC-397** Idempotency Key Management (R0) - DONE
- [x] **UC-400** Database Integrity Checks (R4) - DONE
- [x] **UC-401** Backup Restore Verification (R8) - DONE
- [x] **UC-402** Disaster Recovery Exercises (R4) - DONE
- [ ] **UC-405** Data Retention and Deletion Workflow (R6) - PARTIAL - Retention periods per class with floors and a legal hold (job runs, webhook deliveries, idempotency keys, health samples, integrity runs, API usage,...
- [x] **UC-406** API Rate Limiting (R0) - DONE
- [x] **UC-407** Service Health and SLO Monitoring (R4) - DONE
- [x] **UC-408** Client-Server Version Compatibility (R8) - DONE
- [x] **UC-409** Failed Transaction Recovery (R8) - DONE
- [x] **UC-410** Signed Application Updates (R8) - DONE
- [ ] **UC-411** Distributor Portal (R8) - PENDING - Slice 4 (S04). Needs the separate partner identity pool decision (S04-OD-01).
- [x] **UC-412** Manufacturer Integration Framework (R8) - DONE
- [ ] **UC-413** Supplier Portal (R8) - PENDING - Slice 4 (S04).
- [ ] **UC-414** B2B Ordering Portal (R8) - PENDING - Slice 4 (S04). Draft order stays DRAFT until an internal approval (S04-OD-02 limits).
- [ ] **UC-415** Consent-Based Dealer Stock Visibility (R8) - PENDING - Slice 4 (S04).
- [x] **UC-416** Accounting System Adapters (R8) - DONE
- [x] **UC-417** Government Portal Integration Framework (R8) - DONE
- [ ] **UC-418** GST Software Adapter Framework (R8) - PARTIAL - gst-offline-json: filing GSTR-1 or GSTR-3B becomes an assisted task with a fixed checklist that points at the existing GST export (offline-tool JSON,...
- [ ] **UC-419** Product Catalogue Synchronisation (R8) - PARTIAL - Product change feed for devices: GET /sync/pull?entity=products pages by (time with microseconds, id), includes archived products, ends cleanly and s...
- [x] **UC-425** Integration Marketplace and Connector Catalogue (R8) - DONE
- [x] **UC-G15** Weighing-Scale Integration (R8) - DONE
- [ ] **UC-G18** Digital Shelf Label Integration (R8) - PARTIAL - ESL gateway and labels (/integration/devices/:id/labels, labels/sync): each pass reads the price in force (M04 price resolution), pushes only labels...
- [ ] **UC-G20** Custom Workflow Builder (R7) - PENDING - Slice 4 (Doc 28). M02 maker-checker approvals are the fixed workflow today.
