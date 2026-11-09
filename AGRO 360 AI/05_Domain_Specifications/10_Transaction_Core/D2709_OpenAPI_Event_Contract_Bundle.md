# D2709 — OpenAPI & Event Contract Bundle (Transaction Slice)

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored contract catalogue. Machine-readable OpenAPI/JSON Schema files are generated from this in `packages/contracts` during R0–R2; this document is the human-reviewable source. |
| Owner / reviewers | Solution architect (owner); Backend lead, QA lead, Security owner |
| Sources | D2701–D2708; Doc 06; Blueprint V1.0 §10.6 |
| Depends on | D2703–D2708 |
| Required before | R2–R3 implementation |

## 1. Conventions
| Topic | Rule |
|---|---|
| Base path | `/api/v1`; breaking change → new major; additive change allowed within a version |
| Auth | Bearer token (OIDC); tenant and scope derived from token only |
| Headers | `Authorization`, `Idempotency-Key` (required on every mutating call), `X-Correlation-Id` (generated if absent), `If-Match` or body `expected_version` where concurrency matters |
| Commands | `POST /resource` to create; `POST /resource/{id}:action` for state transitions |
| Pagination | cursor: `?limit=&cursor=`; response `{items, next_cursor}`; max limit 200 |
| Filtering/sorting | explicit allow-listed fields |
| Money | string decimal with currency (`"1250.0000"`, `"INR"`); never float |
| Quantity | string decimal with UOM code |
| Timestamps | RFC 3339 UTC |
| Replay | same key + same body → original response (header `Idempotent-Replay: true`); same key + different body → 422 `IDEMPOTENCY_KEY_REUSED` |

## 2. Error envelope
```json
{ "error": { "code": "STOCK_INSUFFICIENT", "message": "Only 3 units available",
  "details": [{"field": "lines[0].qty", "available": "3.000000"}],
  "correlation_id": "..." } }
```
HTTP mapping: 400 validation; 401 unauthenticated; 403 permission; 404 not found or other tenant; 409 invalid state / stale version / conflict; 422 semantic (idempotency reuse, business rule); 429 rate limit; 5xx server (never leaks internals).
Stable codes (selected): VALIDATION_FAILED, PERMISSION_DENIED, NOT_FOUND, INVALID_TRANSITION, STALE_VERSION, IDEMPOTENCY_KEY_REUSED, PERIOD_LOCKED, STOCK_INSUFFICIENT, PRICE_CHANGED, DISCOUNT_EXCEEDS_LIMIT, CREDIT_LIMIT_EXCEEDED, RESTRICTED_PRODUCT, LICENCE_INVALID, SELF_APPROVAL_FORBIDDEN, APPROVAL_STALE, SUPPLIER_BLOCKED, GRN_OVER_RECEIPT, SERIES_NOT_CONFIGURED, PAYMENT_UNKNOWN_OUTCOME, ALLOCATION_EXCEEDS_UNAPPLIED.

## 3. Endpoint catalogue
| ID | Method + path | Permission | Idempotent | Key request fields | Success | Typical errors |
|---|---|---|---|---|---|---|
| CAT-01 | POST /catalogue/products | catalogue.manage | yes | name, category, skus[] | 201 | VALIDATION_FAILED |
| CAT-02 | GET /catalogue/skus?q= | catalogue.view | — | q, limit | 200 | |
| CAT-03 | GET /catalogue/skus/{id}/price?customer=&date= | sales.invoice.create | — | | 200 {price, source} | |
| INV-01 | GET /inventory/availability | inventory.view | — | sku, warehouse, batch? | 200 | |
| INV-02 | POST /inventory/adjustments | inventory.adjust.request | yes | warehouse, lines, reason | 201 | |
| INV-03 | POST /inventory/adjustments/{id}:approve | inventory.adjust.approve | yes | expected_version | 200 | SELF_APPROVAL_FORBIDDEN |
| INV-04 | POST /inventory/goods-receipts | grn.create | yes | po?, supplier, warehouse, lines | 201 | |
| INV-05 | POST /inventory/goods-receipts/{id}:receive | grn.receive | yes | expected_version | 200 | GRN_OVER_RECEIPT |
| INV-06 | POST /inventory/goods-receipts/{id}:reverse | grn.reverse | yes | reason | 200 | INVALID_TRANSITION |
| PUR-01 | POST /procurement/purchase-orders | purchase.order.create | yes | supplier, lines | 201 | SUPPLIER_BLOCKED |
| PUR-02 | POST /procurement/purchase-orders/{id}:approve | purchase.order.approve | yes | expected_version | 200 | APPROVAL_STALE |
| PUR-03 | POST /procurement/purchase-bills | purchase.bill.create | yes | supplier, bill_no, lines | 201 | |
| PUR-04 | POST /procurement/purchase-bills/{id}:match | purchase.bill.match | yes | | 200 {status, variances} | |
| SAL-01 | POST /sales/invoices:finalize | sales.invoice.create | yes | branch, customer?, lines, tenders, client_command_id | 201 | STOCK_INSUFFICIENT, PRICE_CHANGED, RESTRICTED_PRODUCT |
| SAL-02 | POST /sales/invoices/{id}:cancel | sales.invoice.cancel | yes | reason | 200 | PERIOD_LOCKED |
| SAL-03 | POST /sales/returns | sales.return.create | yes | invoice, lines, reason | 201 | |
| SAL-04 | POST /sales/holds | sales.hold | yes | cart | 201 | |
| PAY-01 | POST /payments | payment.record | yes | invoice?, tender, amount | 201 | PAYMENT_UNKNOWN_OUTCOME |
| PAY-02 | POST /receipts | receipt.create | yes | customer, amount, mode | 201 | |
| PAY-03 | POST /receipts/{id}:allocate | receipt.allocate | yes | allocations[] | 200 | ALLOCATION_EXCEEDS_UNAPPLIED |
| FIN-01 | GET /finance/journals/{id} | finance.view | — | | 200 | |
| FIN-02 | POST /finance/journals:reverse | finance.journal.reverse | yes | journal, reason | 201 | PERIOD_LOCKED |
| FIN-03 | POST /finance/periods/{id}:lock | finance.period.lock | yes | | 200 | |
| SYS-01 | POST /sync/push (later) | device scope | yes | commands[] | 200 | |
Each endpoint has request/response JSON Schemas under `packages/contracts/openapi/` and consumer contract tests.

## 4. Event envelope
```json
{ "event_id": "uuid", "event_type": "InvoiceCommitted", "schema_version": 1,
  "tenant_id": "uuid", "aggregate_type": "Invoice", "aggregate_id": "uuid", "aggregate_version": 3,
  "occurred_at": "...", "recorded_at": "...", "correlation_id": "...", "causation_id": "...",
  "producer": "sales", "payload": { } }
```
Delivery: at least once. Consumers record `processed_event(tenant, consumer, event_id)` and are idempotent. Schema evolution: add optional fields only within a version; breaking change → new `schema_version` published in parallel for a deprecation window. Payloads carry ids and amounts, not personal data.

## 5. Event catalogue
| Event | Producer | Key payload | Consumers |
|---|---|---|---|
| PurchaseOrderApproved | procurement | po_id, supplier_id, total | notifications, reporting |
| GoodsReceived | procurement | grn_id, po_id?, lines[sku,batch,qty_base,cost] | inventory projections, reporting |
| BillMatched | procurement | bill_id, status, variance | finance (payable), reporting |
| StockMovementPosted | inventory | movement ids, sku, warehouse, qty_base, source | reporting, alerts, AI features |
| BatchQuarantined / BatchNearExpiry | inventory | sku, batch, reason, date | alerts, compliance |
| InvoiceCommitted | sales | invoice_id, number, branch, totals, tenders | reporting, notifications, loyalty, AI features |
| SaleReturned | sales | return_id, invoice_id, lines | reporting, finance projections |
| PaymentCaptured / PaymentUnknown | payments | payment_id, amount, mode, status | reconciliation, notifications |
| PaymentAllocated | credit | receipt_id, invoice_id, amount | statements, reminders |
| JournalPosted | finance | journal_id, source, totals | reporting, reconciliation |
| PeriodClosed | finance | period_id | reporting, freeze jobs |
| ConsentWithdrawn | customer | customer_id, channel | comms, analytics |

## 6. Compatibility policy
Additive changes are backward compatible. Removal/rename is breaking → new version. Each consumer (web, mobile, edge, worker, partner) has contract tests in CI; a provider change that breaks a consumer test fails the build. Deprecations are announced in release notes with a minimum support window set by D3708.

## 7. Security requirements
Every endpoint declares its permission; negative tests for 401/403/404-cross-tenant on all endpoints are generated from this catalogue; rate limits per tenant, user and IP; request size limits; no sensitive data in URLs or logs.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2709-OD-01 | Action-suffix style (`:approve`) vs sub-resource style | Architect |
| D2709-OD-02 | Event broker evolution trigger (outbox + BullMQ → broker) | Architect |
| D2709-OD-03 | Public API versioning window | Product |

## 9. Acceptance criteria
- AC-D2709-01: OpenAPI and JSON Schema files exist for every row in §3 and §5.
- AC-D2709-02: Generated negative-security tests pass for all endpoints.
- AC-D2709-03: Contract tests run in CI for each consumer.
- AC-D2709-04: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored (catalogue; machine-readable files to be generated) |
