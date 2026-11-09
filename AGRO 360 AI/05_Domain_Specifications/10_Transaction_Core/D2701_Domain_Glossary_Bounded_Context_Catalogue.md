# D2701 — Domain Glossary & Bounded Context Catalogue

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for domain-owner review. Not approved. Owner authorised start of authoring on 2026-11-01. |
| Owner / reviewers | Solution architect (owner); Product owner, Inventory lead, Finance owner, Security owner (reviewers) |
| Sources | Blueprint V1.0 §5–§9 and §14; Architecture V2.0 §4–§6; Use Case Spec V1.0; Matrix V1.1; ADR-A1–A14 |
| Depends on | Phase 2.6 acceptance (D2603) before implementation |
| Required before | R1 (catalogue/inventory) |
| Assumptions | 16 modules (ADR-A12); franchise = tenant; money NUMERIC(19,4); quantity NUMERIC(18,6) |

## 1. Purpose
One shared vocabulary and one ownership map, so code, tests and documents use the same words and no two modules own the same fact.

## 2. Glossary
| Term | Definition | Notes |
|---|---|---|
| Franchise / Tenant | A customer business of the platform; the isolation boundary | UC text says Franchise; architecture says Tenant |
| Legal entity | A registered business inside a tenant (GSTIN holder) | A tenant may have several |
| Branch (Store, Shop) | A selling location of a legal entity | Billing, shifts and numbering are per branch |
| Warehouse (Godown) | A stock-holding place linked to a branch | Stock is always held at warehouse level |
| Location (bin) | Optional position inside a warehouse (rack, shelf) | Not required in R1 |
| Product | A catalogue item definition | Has category, brand, tax class |
| SKU | Sellable/stockable unit of a product at a pack size | Identity never changes after first transaction |
| Variant / Pack size | Different pack of the same product (1 L, 5 L) | Each is its own SKU |
| Base UOM | The unit in which stock quantity is stored for a SKU | Fixed after first movement |
| Transaction UOM | Unit used on a document line | Converted to base UOM at posting |
| UOM conversion | Versioned factor between two units for a SKU | Past postings keep the factor used |
| Batch / Lot | Manufacturer production lot with batch number, mfg and expiry dates | Stock of a batch-tracked SKU is per batch |
| FEFO | First-expiry-first-out selection of batches | Default for expiry-tracked SKUs |
| Stock movement | One immutable row that changes stock of a SKU/batch at a warehouse | Append-only |
| Stock balance | Current on-hand and reserved quantity per warehouse/SKU/batch | Projection kept in the same transaction as the movement |
| Reservation | Quantity held for an order or transfer | Expires; reduces available, not on-hand |
| Available stock | on_hand − reserved | What a sale may use |
| Quarantine | Stock held aside (expired, damaged, recalled) | Not available for sale |
| Adjustment | Approved manual correction to stock | Creates compensating movements |
| Count variance | Difference between counted and system stock | Posts as adjustment after approval |
| Requisition | Internal request to buy | Optional step before PO |
| RFQ / Quote | Request for quotation and supplier response | Before PO |
| Purchase order (PO) | Commitment to buy from a supplier | Has lines, approval, revisions |
| GRN (goods receipt) | Record of goods physically received against a PO or directly | Posts stock |
| GRNI | Goods received not invoiced — accrual liability | Cleared when the bill is matched |
| Purchase bill | Supplier's invoice entered in the system | Matched to PO and GRN |
| 3-way match | Comparison of PO, GRN and bill quantities and prices within tolerance | Gate for payable recognition |
| Invoice | Sales document that finalises a sale | Immutable after finalisation |
| Bill of supply | Invoice for exempt/non-taxable supply | Mixed baskets can need both |
| Credit note / Debit note | Document that reduces/increases a customer or supplier balance | Never edits the original |
| Receipt (customer) | Money received from a customer | May be unapplied |
| Allocation | Application of a receipt to open invoices | Cannot exceed unapplied amount |
| Credit account (udhari) | Customer's running credit position | One authoritative balance |
| Journal | Balanced set of debit/credit lines | Immutable once POSTED |
| Posting rule | Mapping from a business event to accounts | Versioned, effective-dated |
| Fiscal period / Financial year | Accounting calendar units that can be locked | Posting into a locked period is rejected |
| Document series | Numbering sequence for a document type per branch and year | Gapless where required |
| Command | A request to change state | Carries idempotency key |
| Event | A fact that has happened | Published through the outbox |
| Outbox | Table written in the same transaction as state, relayed to consumers | At-least-once delivery |
| Idempotency key | Client-supplied key making a retry safe | Unique per tenant + operation |
| Tenant context | Verified tenant identity attached to every request, job and query | Never taken from the request body |
| Maker-checker | Rule that the creator cannot approve their own item | Applies to adjustments, write-offs, payroll, etc. |
| PostingPort | In-process interface through which modules ask Finance to post a journal | Synchronous in the same transaction (ADR-A4) |

## 3. Bounded contexts and ownership
| Module | Owns (single writer) | Must not own | Public ports it exposes |
|---|---|---|---|
| M01 Platform | Tenant, plan, entitlement, usage | Business data of tenants | TenantDirectory, EntitlementCheck |
| M02 Identity | User, role, session, device, approval policy | Business rules | AuthContext, PermissionCheck, ApprovalCheck |
| M03 Org & Config | Entity, branch, warehouse, FY, tax config, document series | Product or stock | SeriesAllocator, BranchDirectory, EffectiveConfig |
| M04 Catalogue | Product, SKU, UOM, price list, barcode | Stock balance, invoices | ProductLookup, PriceResolver, UomConverter |
| M05 Inventory | Movement, balance, batch, reservation, count, transfer | Financial journal, invoice | StockPoster, AvailabilityQuery, BatchSelector |
| M06 Procurement | Supplier, PO, GRN, purchase bill, match | Direct balance edits | PurchasingCommands |
| M07 Sales | Invoice, quotation, order, return, shift | Ledger/balance edits | SalesCommands |
| M08 Customer | Customer, farm, consent | Credit balance | CustomerLookup, ConsentCheck |
| M09 Credit | Credit account, receipt, allocation | Separate competing udhari store | CreditCheck, ReceivableCommands |
| M10 Finance | Account, journal, period, posting rule | Business documents | PostingPort, PeriodCheck |
| M11 Tax & Compliance | Tax transaction, licence rule, recall case | Product master | TaxCalculator, RestrictionEvaluator |

## 4. Context map (relationships)
| Upstream → Downstream | Style | Mechanism |
|---|---|---|
| M04 → M06, M07 | Customer–supplier | ProductLookup, PriceResolver (read, same process) |
| M05 ← M06, M07 | Customer–supplier | StockPoster in the caller's transaction |
| M10 ← M05, M06, M07, M09 | Open-host service | PostingPort in the caller's transaction |
| M11 → M07, M06 | Conformist (rules are authoritative) | TaxCalculator, RestrictionEvaluator |
| M09 ↔ M07 | Partnership | CreditCheck before finalise; receivable created at finalise |
| Any → M13, M14, M15, M16 | Published language | Events via outbox |
| External providers | Anti-corruption layer | Adapters in M16 |

## 5. Cross-module transaction participation
| Business operation | Participating modules (one DB transaction) | Asynchronous after commit |
|---|---|---|
| Goods receipt | M06, M05, M10 | notification, projections |
| Purchase bill match | M06, M10 | payable ageing projection |
| Sales invoice finalise | M07, M04 (read), M11 (read), M05, M09, M10, M03 (number) | PDF, message, loyalty, projections |
| Customer receipt + allocation | M09, M10 | statement, reminders |
| Stock adjustment | M05, M10 | alerts |

## 6. Invariants (cross-context)
| ID | Invariant |
|---|---|
| INV-01 | Every tenant-owned row has tenant_id and is covered by row-level security |
| INV-02 | Stock changes only through StockPoster; movements are append-only |
| INV-03 | Journals balance (Σ debit = Σ credit) and are immutable once posted |
| INV-04 | A finalised invoice is never edited; correction is a return, credit note or reversal |
| INV-05 | One authoritative credit balance per customer |
| INV-06 | A command with the same idempotency key produces at most one set of effects |
| INV-07 | Approvals bind to exact payload and expire |
| INV-08 | No module reads or writes another module's tables |
| INV-09 | Posting into a locked period is rejected |
| INV-10 | Money is exact decimal with currency; quantity has an explicit UOM |

## 7. Naming conventions
Tables: snake_case, schema = module. IDs: UUIDv7. Timestamps: UTC `timestamptz`; business dates as `date` with branch timezone. Status columns: text enums with check constraints. Events: `PastTense` + version. Commands: `VerbNoun`.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2701-OD-01 | Is "Location/bin" required in R1 or deferred to R5? | Product + Inventory |
| D2701-OD-02 | Single legal entity per tenant at launch, or several? | Product + Finance |
| D2701-OD-03 | Canonical English/Marathi/Hindi labels for glossary terms | Product |

## 9. Acceptance criteria
- AC-D2701-01: Every term in code, API names and UC text maps to a glossary entry or is added.
- AC-D2701-02: Each aggregate has exactly one owning module (reviewed by architect).
- AC-D2701-03: Architecture tests fail the build on any cross-module import outside public/.
- AC-D2701-04: Named reviewers record ACCEPT / ACCEPT WITH CONDITIONS / REJECT.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored after owner authorisation to start |
