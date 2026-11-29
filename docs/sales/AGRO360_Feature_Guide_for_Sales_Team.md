# AGRO 360 AI — Feature Guide for the Business & Sales Team

**Product:** AGRO 360 AI — a cloud ERP for agro-retail shops and franchises (fertilizer, seed, pesticide and other farm-input dealers).

AGRO 360 AI runs the whole shop in one system: counter billing, stock with batch and expiry, purchasing, farmer records, credit and collections, accounting, GST and agri-licence compliance, staff and payroll, reports, and an AI assistant that works in the owner's language. One franchise can run many branches, and every franchise's data is kept completely separate.

**Who uses it:** shop owner / franchise admin, branch manager, cashier, purchase and store staff, accountant, field officer, and our platform team (who manage franchises and plans).

---

## 1. Billing & Point of Sale (POS)

**POS billing screen** — A fast counter screen for creating bills. The cashier searches products (including by barcode), adds quantities and takes payment. Taxes, batch and expiry are filled in automatically.

**Customer selection and quick add** — Pick an existing farmer or customer, or add a new one in seconds without leaving the bill.

**Split and multi-mode payment** — One bill can be paid by cash, UPI, card or credit in any combination, for example part cash and the rest on credit.

**GST tax invoice** — Produces a proper GST invoice with HSN codes, CGST/SGST/IGST split, batch and expiry, the shop's licence numbers and the amount in words. Reprints are marked "DUPLICATE COPY".

**Bill of supply** — For composition dealers or fully exempt sales, the system issues a Bill of Supply from its own number series instead of a tax invoice.

**Print and share invoice** — Prints on A4 or 80 mm thermal paper and can be saved as a PDF. Templates and visible fields are configurable per franchise.

**Hold and resume bill** — Park a customer's bill while serving someone else, then resume it later.

**Automatic batch selection (earliest expiry first)** — The system picks the batch that expires first, never sells an expired or quarantined batch, and splits a line across batches when needed. The cashier can choose a batch manually if required.

**Discounts within limits** — Line and bill discounts are allowed only up to the limit set for the cashier's role. Where no limit is set, no discount is allowed.

**Price override with approval** — A cashier can change a price only if permitted, never above MRP, and a deeper cut needs a higher permission. Subsidized items can never be overridden.

**Promotional schemes and offers** — Create offers such as "% or ₹ off from a minimum quantity within dates". One person creates a scheme and another activates it. The POS shows the best applicable offer and what the customer needs to buy to unlock the next one.

**Credit sale with limit check** — Sells on credit only if the customer is within their credit limit and not on hold. The due date comes from the customer's terms. Two bills at the same moment cannot both slip past the limit.

**Wholesale and dealer (B2B) sale** — Sells to dealers at dealer prices with GSTIN validation, place of supply and IGST for inter-state sales.

**Regulated product sale validation** — Before stock moves, the sale is checked against compliance rules: product not banned, a valid branch licence for the category, farmer ID where required. An expired licence blocks the sale.

**Quotation (estimate)** — Give a customer a priced estimate and convert it into an invoice later.

**Sales order and seasonal booking** — Take bookings ahead of the season for delivery later.

**Advance receipt against booking** — Collect an advance on a booking and adjust it against the final invoice.

**Convert quotation or order to invoice** — Turn a quotation or sales order into an invoice in one step without re-entering items.

**Delivery challan and delivery tracking** — Create delivery challans and track goods to the customer's farm or shop.

**Subsidized fertilizer sale record** — Records subsidized fertilizer sales with the details government schemes require.

**Sales return and credit note** — Returns are made against the original invoice; quantity cannot exceed what was sold, tax and revenue are reversed at the original values, and stock goes back to the original batch.

**Invoice cancellation** — Cancel an invoice with a mandatory reason. Stock and accounts are reversed by new entries and the invoice number is kept as "CANCELLED". Nothing is ever deleted.

**Shift and cash drawer open/close** — Each cashier opens a shift with an opening cash amount and closes it with a count, so cash differences are visible.

**Day-end closing** — Closes the day's sales and cash for the branch.

**Loyalty points** — Customers earn points on purchases and redeem them as payment on later bills.

**Cross-sell suggestions at POS** — Suggests related products while billing, for example a matching pesticide with a seed purchase.

**Sales register and day book** — A complete register of all sales and a daily book of transactions.

---

## 2. Inventory, Batch & Warehouse

**Opening stock entry** — Load starting stock by product, batch, expiry and warehouse when a shop begins using the system.

**Stock ledger (movement journal)** — Every stock movement is recorded permanently. It cannot be edited; mistakes are fixed by new correcting entries, so stock history is always trustworthy.

**Stock inquiry** — See stock by branch, warehouse and batch at any time.

**Intra-branch warehouse transfer** — Move stock between warehouses within a branch.

**Inter-branch stock transfer** — Send stock from one branch to another, with approval rules by value and tracking of goods in transit.

**Physical stock count and variance approval** — Count stock, review differences between the count and the system, approve and post the variance.

**Cycle-count scheduling** — Schedule regular partial counts so the whole shop is verified through the year without closing.

**Reorder levels and safety stock** — Set minimum stock per product; the system flags what to reorder and how much buffer to hold.

**Economic order quantity and lot sizing** — Recommends sensible order quantities.

**Stock valuation** — Values stock using the method the owner chooses (weighted average is the books method) and reconciles inventory with the accounts.

**Damaged and return-to-vendor stock** — Records damaged goods and goods sent back to suppliers.

**Stock reservation and allocation** — Reserve stock for an order or booking so it cannot be sold elsewhere; reservations expire automatically if not used.

**Serial number tracking** — Track individual items by serial number where needed.

**Barcode scanning** — Scan barcodes during stock receiving, counting and transfers.

**Item movement history and genealogy** — See where a batch came from and where every unit went, from supplier to customer.

**Slow-moving, dead stock and stock aging** — Reports that show what is not selling and how old stock is, grouped into age buckets, so money is not locked in dead stock.

**Goods in transit** — Know what has left one location and not yet arrived at another.

**Stock freeze during audit** — Freeze stock movement while an audit or count is in progress.

**Stock discrepancy investigation** — A workflow to investigate and resolve stock differences.

**Warehouse capacity management** — Track how full each warehouse is.

**Loading and unloading record** — Record loading and unloading activity for trucks and godowns.

---

## 3. Purchasing & Suppliers

**Supplier master** — A complete record of each supplier, with contacts and bank details.

**Purchase requisition and approval** — Staff request items; a manager approves before any order is placed.

**Purchase order (PO) with approval by value** — Create POs; higher-value orders need higher-level approval. The PO is then sent to the supplier.

**Goods receipt note (GRN)** — Record what actually arrived against a PO.

**Partial receipt and backorders** — Receive a PO in parts; the balance stays open as a backorder.

**Quality check and rejection at receipt** — Reject or quarantine goods that fail inspection when they arrive.

**Purchase bill with 3-way match** — The supplier's bill is checked against the PO and the goods received before it is accepted, preventing overpayment.

**Direct purchase without PO** — For urgent or small buys that skip the PO process.

**Purchase return and debit note** — Return goods to a supplier and raise a debit note.

**Supplier payments** — Pay supplier bills and track what is outstanding.

**Supplier ledger and outstanding** — The full account of what is owed to each supplier.

**Company schemes and claims tracking** — Track manufacturer schemes and the claims the shop is owed.

**Shortage and damage claims** — Raise claims on suppliers for short or damaged deliveries.

**Landed cost allocation** — Spread freight and other costs over the items so true product cost is known.

**Purchase price history** — See how each product's purchase price changed over time.

**Supplier performance rating and lead-time history** — Rate suppliers on delivery and quality and see how long they really take.

**Supplier quotation request (RFQ), comparison and award** — Ask several suppliers for quotes, compare them side by side and award the order.

**Purchase register** — A full register of all purchases.

---

## 4. Product Catalogue & Pricing

**Category hierarchy** — Organise products into categories and sub-categories.

**Product (SKU) master with change history** — Create products with full detail; every edit is recorded.

**Deactivate or archive product** — Retire a product without losing its history.

**Brand and manufacturer master** — Keep a list of brands and manufacturers.

**Units of measure and conversions** — Handle kg, litre, bag, packet and conversions between them.

**Variants and pack sizes** — One product in several pack sizes.

**HSN and GST mapping** — Link each product to its HSN code and GST rate.

**Technical composition and grade** — Store composition details.

**Fertilizer grade and nutrient attributes** — NPK and nutrient content for fertilizers.

**Seed variety and crop attributes** — Variety, crop and suitability for seeds.

**Pesticide active ingredient and classification** — Active ingredient and hazard class for pesticides.

**Product label and instruction versioning** — Keep versions of label and usage instructions.

**Subsidized fertilizer configuration** — Flag and configure subsidized items.

**Crop-product mapping and substitution rules** — Link products to the crops they suit and define which products can substitute for one another.

**Wholesale and retail price tiers** — Different price levels for retail and wholesale customers.

**Branch-specific pricing** — Set different prices for different branches.

**Product bundles and kits** — Sell several products together as one kit.

**Bulk product import** — Load many products at once from a spreadsheet.

---

## 5. Farmers & Customers (CRM)

**Farmer and customer registration** — A full customer record with village, contact and category.

**Customer categories** — Group customers (retail, dealer, farmer groups) with their own pricing and terms.

**Households and contacts** — Link family members and contacts to one household.

**Farm profile, multiple farms and plots** — Record each farmer's farms and the plots within them, with area and soil details.

**Seasonal crop plan and crop cycle history** — What each farmer plants each season and what they planted before.

**Crop input application history** — What fertilizer or pesticide was applied, and when.

**Seasonal purchase plan** — Plan the inputs a farmer will need for the season so the shop can stock ahead.

**Customer purchase history** — Everything a customer has ever bought.

**Interaction and field visit log** — Record calls, visits and conversations.

**Complaints, feedback and resolution workflow** — Log complaints, assign them, resolve them and track resolution time and trends.

**Expert consultation booking** — Book a crop expert for a farmer.

**Farmer groups, FPOs and co-operatives** — Manage groups of farmers and their organisations.

**Village and territory master** — Define villages and sales territories.

**Field officer assignment** — Assign farmers to field officers; each officer sees only their own territory.

**Consent management and communication preferences** — Record what each customer has agreed to and how they want to be contacted.

**Bulk customer import** — Load customers from a spreadsheet.

**Duplicate detection and merge** — Find and merge duplicate customer records.

**Customer segmentation and retention cohorts** — Group customers by rules (crop, village, spend) for targeted offers and to track who keeps coming back.

**Greetings and occasion messages** — Prepare greeting and festival messages for customers.

**Local agricultural event calendar** — Track local events and seasons that drive demand.

**Customer data deletion and anonymization** — Meets privacy requests by removing or anonymizing personal data.

---

## 6. Credit & Collections

**Credit limit setup** — Set a credit limit for each customer.

**Credit terms and harvest-linked due dates** — Set payment terms, including due dates tied to harvest time, which is how farm credit really works.

**Overdue interest** — Calculate interest on overdue balances.

**Receive customer payment and allocate** — Record payments and apply them to the right bills.

**Customer ledger and statement** — A complete statement of each customer's account.

**Receivables aging report** — See how much is overdue and for how long.

**Automated collection reminders** — Reminders for customers with dues.

**Collection follow-up tasks** — Assign follow-up tasks to staff.

**Promise-to-pay tracking** — Record a customer's promise to pay on a date and see who broke their promise.

**Cheque management** — Track received cheques, deposits and bounces.

**Credit hold on overdue customers** — Automatically stop further credit sales to customers with overdue dues.

**Bad debt write-off** — Write off amounts that cannot be recovered, with proper approval.

**Guarantor records** — Record guarantors against credit.

**Settlement discount** — Offer a discount for early or full settlement.

---

## 7. Accounting & Finance

**Double-entry accounting engine** — Every transaction is recorded in balanced journals; an unbalanced entry cannot be saved.

**Chart of accounts and ledger accounts** — A ready chart of accounts that the franchise can adjust.

**Automatic posting** — Sales, purchases, receipts, payments and stock movements post to the books automatically.

**Manual journal voucher and contra voucher** — For adjustments and cash/bank transfers.

**Expense management and approval** — Record expenses, with an approval workflow.

**Petty cash** — Manage small cash expenses.

**Bank accounts, statement import and reconciliation** — Import bank statements and match them to the books, with suggested matches.

**Cash book, bank book and day book** — The standard books of account.

**Trial balance, profit & loss, balance sheet, general ledger** — The full set of financial reports.

**Branch-wise profit & loss and cost centres** — See profit for each branch.

**Multi-branch consolidation** — Combine all branches into one set of accounts.

**Period locking and close** — Once a period is closed, nothing can be posted into it.

**Reversal of finalized documents** — Corrections are made by reversal entries, never by editing.

**Credit and debit adjustments** — Adjust customer and supplier balances with proper documents.

**Receivable and payable aging** — Aging for both what customers owe and what the shop owes.

**Tax liability reconciliation** — Reconcile tax in the books with tax returns.

**Cash-flow actual and forecast** — See cash movement and a forward view.

**Working capital analysis** — Understand cash tied up in stock and receivables.

**Budget management** — Set and track budgets.

**Immutable audit trail** — A permanent record of who did what and when.

**Financial exception queue** — A list of unusual financial items for review.

**Accounting export mapping** — Export data in the format other accounting systems expect.

**Intercompany transactions** — Handle transactions between related entities.

---

## 8. Tax & Agri Compliance

**GSTR-1 data preparation** — Prepares outward-supply data for GSTR-1.

**GSTR-3B summary** — Prepares the monthly summary return figures.

**HSN summary report** — The HSN-wise summary needed for returns.

**Input tax credit register** — Track GST credit available on purchases.

**TDS and TCS configuration** — Configure tax deducted and collected at source.

**Licence-based sale enforcement** — The system checks the branch licence for each regulated category and blocks the sale if it has expired. The agro licence register tracks licences, categories and renewals.

**Pesticide sale and stock register** — The statutory register for pesticides.

**Fertilizer stock and sale register** — The statutory register for fertilizers.

**Seed lot register** — Track seed lots through the shop.

**Banned and restricted ingredient management** — Maintain lists of banned and restricted items; the POS refuses them.

**Product registration status** — Track whether each product's registration is valid.

**Manufacturer and dealer authorisation evidence** — Store proof that the shop is authorised to sell a brand.

**Product sample and inspection workflow** — Handle samples taken by inspectors.

**Contamination and quarantine handling** — Quarantine affected stock so it cannot be sold.

**Jurisdiction-specific rule configuration** — Set rules that differ by state or district.

**Restricted transaction validation** — Checks restricted sales at the moment of billing.

---

## 9. Staff & Payroll

**Employee master** — A record for each employee.

**Attendance with mobile check-in** — Staff mark attendance from their phone.

**Leave management** — Apply for and approve leave.

**Salary structure** — Define salary components for each employee.

**Monthly payroll processing** — Calculates the month's payroll in one run.

**Salary payment and payslips** — Records salary payment and produces payslips.

**Sales commission and incentives** — Calculates commission and incentives for sales staff.

**Field staff visit tracking** — Tracks visits made by field staff.

**Employee advances and recovery** — Give salary advances and recover them from future pay.

**Staff performance report** — Compares staff on sales and productivity.

---

## 10. Reports & Dashboards

**Franchise owner dashboard** — One screen with sales, stock, receivables and alerts for the whole franchise.

**Branch manager dashboard** — Today's sales against yesterday, sales by hour, open shifts, approvals waiting, promises to pay due, low-stock and near-expiry alerts, overdue receivables and top products.

**Sales analysis reports** — Sales by product, category, branch, customer and period.

**Purchase analysis reports** — What was bought, from whom and at what price.

**Inventory reports** — Stock, valuation and movement reports.

**Product profitability** — Which products actually make money.

**Collection efficiency** — How well dues are being collected.

**Seasonal comparison** — Compare this season with earlier seasons.

**Cross-branch comparison** — Compare branches against one another.

**Tax summary reports** — Tax collected and paid.

**Expiry and damage loss report** — What was lost to expiry and damage.

**Customer analytics** — Who your best customers are and how they behave.

**Staff productivity report** — Bills, sales, discounts, returns and hours per cashier.

**Custom report builder** — Build and save your own report views.

**Audit trail report** — Who did what, with filters by user, action and date.

**Export to CSV, Excel and PDF** — Every report can be downloaded in these formats.

---

## 11. AI & Intelligence

### Talk to the system
**AI business assistant** — Ask questions in English, Hindi, Marathi or Hinglish, by typing or by voice, for example "aaj ki sales kitni hui?". It answers from the franchise's own data, can open screens, search and fill forms for the user, and never submits a transaction on its own.

**Natural-language reports and filters** — Ask for a report in plain words and have it drafted and filtered for you.

**Voice input for billing and search** — Speak to search products or build a bill.

**Smart multilingual product search** — Find products by typing in different languages and spellings.

### Plan and buy
**Demand forecasting per product and branch** — Predicts how much of each product each branch will sell.

**Seasonal demand planning** — Plans stock ahead of each crop season.

**AI reorder suggestions** — Suggests what to reorder and how much.

**Forecast explainability and accuracy dashboard** — Shows why a forecast was made and how accurate past forecasts were.

**Procurement budget scenarios** — Try "what if" buying plans against a budget.

**Supplier invoice OCR** — Read a photographed supplier invoice and turn it into a draft purchase bill.

### Protect cash and stock
**Customer credit-risk scoring** — Rates how risky each customer is to lend to.

**Collection prioritization** — Tells staff which dues to chase first.

**Inactive and churn-risk customer detection** — Finds customers who have stopped buying or are about to.

**Transaction anomaly detection and investigation** — Flags unusual transactions and gives a workspace to investigate them.

**Supplier price anomaly detection** — Flags suppliers charging unusual prices.

**Expiry risk and liquidation suggestions** — Warns about stock nearing expiry and suggests how to clear it.

**Pricing suggestions** — Recommends prices.

**Cash-flow risk alerts** — Warns before cash runs short.

**Daily exception digest and weekly business insights** — A short daily list of things needing attention and a weekly summary of the business.

### Agronomy
**Pest and disease identification from a photo** — Photograph a crop problem and get a likely diagnosis.

**Product recommendation for the problem** — Suggests suitable products from the shop's stock.

**Crop advisory generation** — Produces crop advice.

**Weather-based alerts** — Alerts linked to weather conditions.

**Product label scan** — Photograph a product label to draft its attributes.

**Camera-assisted shelf stock estimate** — Estimate stock on the shelf from a photo.

**Village demand model and crop heatmap** — Shows demand and crop distribution by village to predict shortages.

### Marketing and growth
**AI marketing message drafts** — Drafts customer messages.

**Staff training assistant** — Helps train new staff.

**Business expansion simulator** — Test the effect of opening a new branch or expanding.

### Control and trust
**Human approval policies and dry-run** — Set which AI actions need a person's approval and preview an action before it happens.

**AI audit and decision provenance** — Every AI decision is logged with how it was reached.

**Quotas and kill switch** — Cap AI usage and switch the AI off instantly if needed.

**Model drift detection** — Detects when an AI model's accuracy starts to slip.

---

## 12. Platform & Franchise Management

**Create and manage franchises** — Set up a new franchise with its own unique code, profile and admin user.

**Automatic set-up of defaults** — A new franchise is created with default roles, settings and chart of accounts.

**Subscription plans and overrides** — Define plans and tailor them per franchise.

**Feature entitlements** — Switch features on or off for each franchise.

**Usage limits and metering** — Enforce limits on branches, users, products and invoices per month, and meter usage.

**White-label branding** — Franchises can carry their own branding.

**Suspend, reactivate and terminate** — Suspend a franchise, and terminate it with a full data export.

**Announcements** — Broadcast notices to franchises.

**Support access and audit viewer** — Controlled, audited access for support staff.

**Platform dashboard** — Franchises by status, growth, plans in use and set-up problems.

---

## 13. Users, Security & Organisation Setup

**Login with franchise code** — Each franchise's staff sign in against their own franchise.

**Users, custom roles and permission matrix** — Create roles and decide exactly what each can do.

**Branch scoping** — Restrict users to the branches they work in.

**Approval limits and maker-checker** — Set role limits for discounts, refunds, stock adjustments and orders; one person prepares and another approves.

**Session and device management** — See and revoke logged-in sessions and devices.

**Brute-force lockout** — Locks an account after repeated failed logins.

**Two-factor authentication and password reset** — Extra login security and self-service reset.

**Security incident workflow** — Record and handle security incidents.

**Branches and warehouses** — Set up the shop's branches and warehouses.

**Financial year setup and locking** — Define the financial year and lock closed years.

**GST configuration, document number series and payment modes** — Configure tax, invoice numbering and accepted payment types.

**Company profile and print templates** — Store company details and tailor printed documents.

**General business policies** — Typed settings such as costing method.

**Multi-language interface** — The screens work in 23 languages, including Hindi and Marathi.

---

## 14. Integrations, Offline & Reliability

**Public REST API with API keys** — Lets other software connect securely.

**Outbound webhooks** — Notifies other systems when something happens.

**API rate limiting** — Protects the system from overload.

**Connector catalogue and adapters** — Framework for connecting accounting software, manufacturers and government portals.

**Weighing-scale integration** — Connects weighing scales.

**Digital shelf labels** — Pushes current prices to electronic shelf labels.

**Payment gateway integration** — Collect payments through a payment gateway.

**Data import wizard** — Guided import of customers, products and other data when moving from another system.

**Offline billing and sync** — Billing continues without internet; transactions are kept encrypted on the device and synced safely later, each applied exactly once, with rules for resolving conflicts.

**Installable mobile app (PWA)** — Owners and field staff install the app on a phone from the browser.

**Sync health dashboard** — See what has and has not synced.

**Backup and restore, integrity checks, disaster-recovery exercises** — Backups are verified and restores are rehearsed.

**Monitoring, health and failed-transaction recovery** — Watches system health and recovers failed transactions.

**Data retention and deletion** — Retention periods per type of data, with legal hold.

---

## 15. Key Selling Points

1. **Built for farm inputs, not generic retail** — batch and expiry, earliest-expiry-first selling, licence and banned-product checks, subsidized fertilizer, crop and season links.
2. **Credit control that fits farming** — harvest-linked due dates, promise-to-pay, automatic credit hold.
3. **Compliance inside the billing flow** — an expired licence or a banned product stops the sale at the counter.
4. **Books you can trust** — balanced journals, uneditable stock and money ledgers, locked periods and a full audit trail.
5. **Many branches, strict separation** — each franchise's data is isolated, and staff see only their branch or territory.
6. **AI in the owner's language** — forecasts, reorder suggestions, credit-risk and expiry alerts, in Hindi, Marathi or English, with human approval and full audit.
7. **Works with weak connectivity** — offline-first billing for counters and field staff.
8. **White-label ready** — branding per franchise for franchisors and distributors.

## 16. Glossary

- **FEFO** — First-Expiry-First-Out: sell the batch that expires first.
- **GRN** — Goods Receipt Note: record of goods received from a supplier.
- **3-way match** — checking that PO, goods received and supplier bill agree before paying.
- **HSN** — product code used on GST invoices.
- **FPO** — Farmer Producer Organisation.
- **POS** — point of sale, the billing counter.
- **PWA** — installable web app that behaves like a mobile app.
- **Maker-checker** — one person prepares, another approves.
- **Franchise** — one customer account (a company) that can have many branches.
