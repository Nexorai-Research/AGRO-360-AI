# D2702 — Transaction ERD & Data Dictionary

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for data-architect review. Not approved; costing and numbering fields marked PENDING depend on ADR-A8/A9 sign-off. |
| Owner / reviewers | Data architect (owner); Solution architect, Finance owner, Inventory lead, Security owner |
| Sources | D2701, Blueprint V1.0 §6, §8; ADR-A1, A5, A6, A7; Doc 05 Database Design |
| Depends on | D2701; Phase 2.6 accepted |
| Required before | R1/R2 migrations |
| Assumptions | PostgreSQL; UUIDv7; qty NUMERIC(18,6); money NUMERIC(19,4); RLS on all tenant tables |

## 1. Conventions (apply to every tenant table)
| Column | Type | Rule |
|---|---|---|
| id | uuid | PK part; UUIDv7 |
| tenant_id | uuid NOT NULL | PK part; FK to platform.tenant; RLS key |
| created_at / created_by | timestamptz / uuid | set once |
| updated_at / row_version | timestamptz / int | optimistic concurrency where mutable |
Primary key is `(tenant_id, id)`. Child FKs are composite `(tenant_id, parent_id)` so a row can never point to another tenant's parent. Ledger tables have no `updated_*` and no UPDATE/DELETE privilege.
RLS: `USING/WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid)`, FORCE enabled; app role has no BYPASSRLS.

## 2. ERD (logical)
```
platform.tenant 1─* org.legal_entity 1─* org.branch 1─* org.warehouse
catalogue.product 1─* catalogue.sku *─1 catalogue.uom ; sku 1─* catalogue.uom_conversion
procurement.supplier 1─* purchase_order 1─* po_line *─1 sku
purchase_order 1─* goods_receipt 1─* grn_line *─1 sku, batch
goods_receipt 1─* purchase_bill (via bill_grn_link) ; purchase_bill 1─* bill_line
inventory.batch *─1 sku ; stock_movement *─1 sku, warehouse, batch? ; stock_balance (sku,warehouse,batch)
sales.invoice 1─* invoice_line *─1 sku, batch ; invoice 1─* invoice_payment
credit.receipt 1─* allocation *─1 invoice
finance.journal 1─* journal_line *─1 account ; every movement/invoice/receipt/bill → journal via source_type+source_id
shared: outbox_message, idempotency_record, audit_event, processed_event, document_series
```

## 3. Data dictionary — shared platform tables
| Table | Key columns | Constraints / notes | Retention |
|---|---|---|---|
| platform.tenant | id, code (unique), name, status, plan_id | status in (DRAFT, ACTIVE, SUSPENDED, TERMINATED) | until termination + policy |
| org.legal_entity | id, tenant_id, name, gstin?, state_code | gstin unique per tenant when present | life of tenant |
| org.branch | id, tenant_id, legal_entity_id, code, name, timezone | code unique per tenant | life |
| org.warehouse | id, tenant_id, branch_id, code, name, kind | code unique per tenant | life |
| org.financial_year | id, tenant_id, legal_entity_id, start_date, end_date, status | non-overlapping; status OPEN/LOCKED | permanent |
| org.document_series | id, tenant_id, branch_id, doc_type, fy_id, prefix, next_no | UNIQUE (tenant, branch, doc_type, fy); allocation by row lock | permanent |
| shared.outbox_message | id, tenant_id, aggregate_type, aggregate_id, aggregate_version, event_type, schema_version, payload jsonb, created_at, published_at | index on (published_at IS NULL, created_at) | 30–90 days after publish (policy) |
| shared.idempotency_record | tenant_id, scope, key, request_hash, response_ref, status, created_at | UNIQUE (tenant, scope, key); same key + different hash → 422 | 24–72 h minimum (policy) |
| shared.processed_event | tenant_id, consumer, event_id | UNIQUE (tenant, consumer, event_id) | 30–90 days |
| shared.audit_event | id, tenant_id, actor_id, device_id, action, target_type, target_id, before_hash, after_hash, outcome, correlation_id, at | append-only; partition by month | per legal retention |

## 4. Catalogue
| Table | Key columns | Constraints |
|---|---|---|
| catalogue.uom | id, tenant_id, code, name, precision, dimension | code unique per tenant; dimension in (count, weight, volume, length) |
| catalogue.product | id, tenant_id, category_id, brand_id, name, status | |
| catalogue.sku | id, tenant_id, product_id, code, barcode?, base_uom_id, batch_tracked bool, expiry_tracked bool, tax_class, hsn, status | code unique per tenant; base_uom_id immutable after first movement |
| catalogue.uom_conversion | id, tenant_id, sku_id, from_uom_id, to_uom_id, factor NUMERIC(18,9), valid_from, valid_to | non-overlapping per (sku, from, to); factor > 0 |
| catalogue.price_list / price_rule | list: id, scope(base/branch/tier/customer), valid_from/to; rule: sku_id, price NUMERIC(19,4), min_qty | effective-dated; resolution order in D2706 |

## 5. Procurement
| Table | Key columns | Constraints |
|---|---|---|
| procurement.supplier | id, tenant_id, code, name, gstin?, bank_ref, payment_terms, status | code unique per tenant |
| procurement.purchase_order | id, tenant_id, branch_id, supplier_id, number, revision, status, order_date, expected_date, total NUMERIC(19,4), approved_by, approved_at | status per D2703; number from series; revision ≥ 1 |
| procurement.po_line | id, po_id, sku_id, ordered_qty, txn_uom_id, ordered_qty_base, unit_price, tax_amount, status | ordered_qty > 0; ordered_qty_base = converted |
| procurement.goods_receipt | id, tenant_id, branch_id, warehouse_id, supplier_id, po_id?, number, status, received_on | po_id nullable (direct purchase) |
| procurement.grn_line | id, grn_id, po_line_id?, sku_id, batch_id?, received_qty, accepted_qty, rejected_qty, damaged_qty, txn_uom_id, *_base, unit_cost | received = accepted + rejected + damaged (check) |
| procurement.purchase_bill / bill_line | bill: supplier_id, supplier_bill_no, bill_date, status, total; line: sku_id, qty, price, tax | UNIQUE (tenant, supplier, supplier_bill_no) |
| procurement.match_result | bill_id, po_id?, grn_id?, status, variances jsonb | status MATCHED / VARIANCE / OVERRIDDEN |

## 6. Inventory
| Table | Key columns | Constraints |
|---|---|---|
| inventory.batch | id, tenant_id, sku_id, batch_no, mfg_date?, expiry_date?, supplier_id?, status (ACTIVE/QUARANTINED/EXPIRED/CLOSED) | UNIQUE (tenant, sku, batch_no, supplier_id); expiry ≥ mfg |
| inventory.stock_movement | id, tenant_id, warehouse_id, sku_id, batch_id?, movement_type, qty_base (signed), txn_qty, txn_uom_id, uom_factor, unit_cost? , source_type, source_id, source_line_id, reversal_of_id?, idempotency_key, posted_at, posted_by | append-only; qty_base ≠ 0; UNIQUE (tenant, source_type, source_line_id, movement_type) to block double posting |
| inventory.stock_balance | tenant_id, warehouse_id, sku_id, batch_id (use zero-uuid when not batch tracked), on_hand, reserved, avg_cost?, updated_at | CHECK on_hand ≥ 0 unless negative-stock exception active; CHECK reserved ≥ 0 AND reserved ≤ on_hand |
| inventory.reservation | id, warehouse_id, sku_id, batch_id?, qty_base, source_type, source_id, expires_at, status | status ACTIVE / CONSUMED / RELEASED / EXPIRED |
| inventory.stock_count / count_line | count: warehouse_id, status, frozen_at; line: sku/batch, system_qty, counted_qty, variance | variance posted as adjustment after approval |

## 7. Sales and credit
| Table | Key columns | Constraints |
|---|---|---|
| sales.invoice | id, tenant_id, branch_id, shift_id?, customer_id?, number, doc_type (TAX_INVOICE/BILL_OF_SUPPLY), status (DRAFT/FINALIZED/CANCELLED), invoice_date, subtotal, discount, tax_total, round_off, total, idempotency_key, finalized_at | number unique per series; FINALIZED rows immutable (trigger) |
| sales.invoice_line | id, invoice_id, sku_id, batch_id, qty_base, txn_qty, uom_id, unit_price, price_source, discount, tax_rule_version, tax breakdown jsonb, line_total | price_source stores which price list produced the price |
| sales.invoice_payment | id, invoice_id, mode, amount, reference, status | Σ payments + credit portion = total at finalise |
| credit.credit_account | tenant_id, customer_id, limit_amount, terms_days, hold bool | one row per customer |
| credit.receipt | id, customer_id, amount, unapplied_amount, mode, reference, status | unapplied_amount ≥ 0 |
| credit.allocation | id, receipt_id, invoice_id, amount | Σ allocations per receipt ≤ receipt.amount; per invoice ≤ outstanding |

## 8. Finance
| Table | Key columns | Constraints |
|---|---|---|
| finance.account | id, tenant_id, code, name, type (ASSET/LIABILITY/EQUITY/INCOME/EXPENSE), parent_id, is_control, active | code unique per tenant |
| finance.fiscal_period | id, tenant_id, legal_entity_id, start_date, end_date, status (OPEN/LOCKED) | no overlap |
| finance.journal | id, tenant_id, legal_entity_id, branch_id, journal_date, period_id, status (POSTED/REVERSED), source_type, source_id, reverses_id?, posting_rule_version, idempotency_key | immutable after insert; deferred trigger Σ debit = Σ credit |
| finance.journal_line | id, journal_id, account_id, debit NUMERIC(19,4), credit NUMERIC(19,4), party_type?, party_id?, cost_centre_id?, branch_id | exactly one of debit/credit > 0 |
| finance.posting_rule | id, event_type, version, valid_from, mapping jsonb | versioned; changes never rewrite old journals |

## 9. Indexing (initial)
- stock_movement: (tenant, warehouse, sku, posted_at); (tenant, source_type, source_id).
- stock_balance: PK covers lookups; partial index on low-stock candidates.
- invoice: (tenant, branch, invoice_date); (tenant, customer, status).
- journal_line: (tenant, account_id, journal_date); (tenant, party_type, party_id).
- outbox_message: partial (published_at IS NULL).
- Partition by month: stock_movement, journal_line, audit_event, outbox_message (when volume justifies).

## 10. Migration and compatibility rules
Expand → migrate → contract; no destructive change in one release. Every migration has a dry run on production-like data and a rollback or forward-fix note. Reference-data seeding (UOM, default accounts) is idempotent. Reviewed SQL for RLS, triggers and constraints.

## 11. Data from the reference system
`ganesh-agroshop` is read-only. Its schema is never copied blindly; only observed concepts (batch stock, purchases, billing, credit, expenses) inform this model.

## 12. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2702-OD-01 | Cost fields on movement/balance finalised after costing ADR-A8 confirmation | Finance |
| D2702-OD-02 | Number gap/void policy on document_series (ADR-A9) | Tax advisor |
| D2702-OD-03 | Retention periods for outbox, idempotency, audit | Privacy + Finance |
| D2702-OD-04 | Whether to keep a single zero-uuid batch for untracked SKUs or a nullable batch with partial unique index | Architect |

## 13. Acceptance criteria
- AC-D2702-01: Migration creates all tables with RLS enabled and forced (introspection test).
- AC-D2702-02: A forged cross-tenant foreign key is rejected by composite FK.
- AC-D2702-03: UPDATE/DELETE on stock_movement, journal, journal_line fails for the app role.
- AC-D2702-04: Unbalanced journal insert fails at commit.
- AC-D2702-05: Duplicate posting of the same source line is rejected by unique constraint.
- AC-D2702-06: Reviewer records decision.

## 14. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored |
