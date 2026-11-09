# S04 — Portals & Partner Ordering Specification (Modules M16, M08, M06, M07)

Version 0.1 DRAFT | 1 November 2026 | Release R8 | Status: proposed
Covers: UC-159, 270/271 (feature level), 411–415, 421–425, UC-G04 (supplier quotes), SRC-240, 263, 269–271.

## 1. Scope
In: farmer/customer self-service portal and mobile app, dealer and distributor portal, supplier portal, B2B ordering portal, consent-based dealer stock visibility, catalogue synchronisation, connector catalogue.
Out: public marketplace operation, payment gateway internals (D3402), manufacturer API specifics (adapter per partner).

## 2. Portal types
| Portal | Users | Can do | Cannot do |
|---|---|---|---|
| Customer / farmer (UC-159) | Farmer, customer (FM) | View own invoices, ledger, advisories; pay dues; message shop; book services | See any other customer, see cost or margin |
| Dealer / distributor (UC-411, 414) | Partner staff | Browse catalogue and tier prices, place draft orders, track delivery, view own statement | Commit orders without internal approval, see franchise stock beyond the shared projection |
| Supplier (UC-413, UC-G04) | Supplier staff | Receive RFQ/PO, submit quotes, confirm delivery, view own payables status | See other suppliers' quotes or franchise customers |
| Dealer stock visibility (UC-415) | Consenting dealers | Read-only availability for agreed SKUs | Real-time ledger access |

## 3. Identity and tenancy
Partner users live in a separate identity pool (ADR-B5, proposed) with their own policies; each account is bound to exactly one franchise and one partner record; there is no cross-franchise partner session. Farmers authenticate with phone-based one-time codes and optional password. All portal calls pass through the same API boundary, tenant context and default-deny authorization as internal users, with portal-specific permission sets. Rate limits and bot protection are stricter than internal clients.

## 4. Ordering flow
1. Partner browses catalogue (published projection, tier prices applied).
2. Partner submits a DRAFT order; system validates items, price source, credit position and availability.
3. Internal user reviews and approves (or auto-approves within configured limits); only then does the sales order commit (S02).
4. Status updates (confirmed, dispatched, delivered) are pushed to the portal; invoices and statements become visible after posting.
5. Supplier flow: RFQ (UC-G04) sent through portal; quotes submitted as new versions; award creates a PO (UC-G05); supplier confirms or revises delivery date.

## 5. Stock visibility and consent
Dealer receives an availability band (for example in stock / low / out) or exact quantity per agreed SKU, refreshed from a projection at a defined interval. Consent is per dealer and per scope, revocable; revocation takes effect immediately. The franchise controls which SKUs and branches are visible.

## 6. Catalogue sync and connectors
Catalogue sync (UC-419) publishes product, pack and price changes as versioned events to partner catalogues; inbound manufacturer feeds are staged, validated and approved before touching the product master. Connector catalogue (UC-425) lists available connectors with capability manifests, credential references, rate limits and health. No integration is promised until provider terms, sandbox and data rights are verified.

## 7. API and events (illustrative)
GET /portal/v1/catalogue; POST /portal/v1/orders; GET /portal/v1/orders/{id}; GET /portal/v1/statement; POST /portal/v1/rfqs/{id}/quotes; GET /portal/v1/stock-visibility.
Events: PortalOrderSubmitted, PortalOrderApproved, PartnerQuoteSubmitted, StockVisibilityRevoked.

## 8. Security
Separate pool and scopes; per-partner row-level restriction; no enumeration of IDs; signed, short-lived download links; audit of partner actions; abuse and replay tests; partner data is personal/business confidential.

## 9. Tests
Partner cannot read another partner's data (IDOR); order stays DRAFT until approved; consent revoke hides stock immediately; quote versions append-only; replay of order submit creates one order; rate limit and lockout; catalogue price tiers match internal price resolution.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| S04-OD-01 | Separate identity pool vs federation (ADR-B5) | Security |
| S04-OD-02 | Auto-approval limits for partner orders | Product + Finance |
| S04-OD-03 | Farmer app scope at launch (PWA only vs Flutter) | Product |
| S04-OD-04 | Payment collection in portal (depends on provider decision) | Finance + Legal |
