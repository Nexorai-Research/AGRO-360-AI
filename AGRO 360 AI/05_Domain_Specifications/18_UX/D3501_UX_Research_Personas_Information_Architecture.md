# D3501 — UX Research, Personas & Information Architecture

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored hypotheses. **No user research has been performed**; personas and journeys below are proposals to be validated with real shop owners, cashiers and farmers. |
| Owner / reviewers | UX lead / Product owner (owner); Domain expert (agro retail), Frontend lead, Accessibility reviewer |
| Sources | Use Case Spec V1.0 §5 (actors); Doc 08 UI/UX; Matrix V1.1; Architecture V2.0 |
| Depends on | Product scope (D3801) |
| Required before | UX design and frontend build (R0 shell, R1+ screens) |

## 1. Context of use (assumptions to validate)
- Counter billing is fast, repetitive and interrupted by customers; one-handed barcode/keyboard use is common.
- Connectivity can be weak; low-end Windows PCs and Android phones are common; thermal printers are standard.
- Users read Marathi, Hindi, English or a mix; many staff are not formally trained in software.
- Farmers use phones and prefer short, visual, local-language interactions.
- Owners check the business on the phone, often outside the shop.

## 2. Personas (hypotheses)
| Persona | Role code | Goals | Pain points to design against | Primary surfaces |
|---|---|---|---|---|
| Franchise owner | FA | Know sales, cash, credit, stock-outs, expiry risk; control approvals | Hidden leakage, too many reports, no time | Owner dashboard, approvals, mobile |
| Branch manager | BM | Run the day: approvals, day-end, stock, collections | Interruptions, paper registers | Manager dashboard, approvals queue |
| Cashier / sales executive | CA | Bill quickly and correctly, handle credit and returns | Slow search, wrong batch, price disputes | POS |
| Purchase officer | PO | Order the right items at the right price, track suppliers | Phone/paper PO, price comparison | Procurement |
| Inventory keeper | IK | Receive, count, transfer, find stock | Batch/expiry mistakes, manual counts | Receiving, counts, mobile scanner |
| Accountant | AC | Close the books, reconcile, file data | Re-keying, mismatches | Finance, reports |
| Field officer | FO | Visit farmers, record needs, collect dues | Offline areas, form typing | Mobile |
| Farmer / customer | FM | See bills, dues, advice, reminders | Trust, language | Portal / app / WhatsApp |
| Dealer / supplier | — | Place orders, see statements | Phone ordering | Partner portal |
| Platform admin / support | SA/PS | Provision tenants, support safely | Blind troubleshooting | Platform console |

## 3. Key journeys (to be refined with research)
| Journey | Persona | Success measure (proposal) |
|---|---|---|
| Sell with cash/UPI | Cashier | Bill completed in ≤ N taps/seconds; zero wrong-batch |
| Credit sale and later collection | Cashier / Manager | Limit check visible; receipt allocated correctly |
| Receive goods against PO | Inventory keeper | Batch and expiry captured without retyping |
| Approve PO / adjustment / discount | Manager / Owner | Decision in one screen with all evidence |
| Day-end close | Manager | Cash difference explained; no open drafts |
| Return a product | Cashier | Rules shown before action; refund method clear |
| Check today's business | Owner | Answer in < 30 seconds on a phone |
| Find a farmer's history | Field officer | Profile in 2 steps, offline-capable (later) |
Targets (N seconds, taps) are set by research and usability tests (D3505), not decided here.

## 4. Information architecture
### 4.1 Global
Top-level areas by role permission: Home (dashboard) · Sell (POS) · Buy (procurement) · Stock · Customers · Money (credit, receipts) · Accounts · Compliance · Reports · People (HR) · Messages · Settings · Platform (SA only). Items the user cannot access are not shown; direct URLs still enforce permission server-side.
### 4.2 Navigation rules
Two levels in the main menu; contextual tabs inside records; global search (SKU, barcode, customer, invoice number); recent items; keyboard shortcuts for POS and lists; breadcrumbs on detail pages; consistent record pattern: header (identity, status) → actions → tabs (details, lines, history, documents, audit).
### 4.3 Screen inventory (initial, by release)
| Release | Screens (examples) |
|---|---|
| R0 | Login, franchise selector/code entry, profile, users/roles, branches/warehouses, document series, audit log |
| R1 | Product list/detail, category, UOM, price lists, opening stock, stock inquiry, adjustments with approval, batch view, near-expiry list |
| R2 | Supplier, PO list/detail/approval, GRN entry, discrepancy queue, purchase bill + match, supplier ledger |
| R3 | POS (billing, hold/resume, payment, print), customer quick-add, invoice list/detail, returns, shift open/close, journals, trial balance, P&L, balance sheet |
| R4 | Credit limits, receipts and allocation, ageing, reminders, licence register, compliance registers, reports, notification centre, backup status |
| R5–R8 | Quotations/orders, delivery, bank reconciliation, GST data, farm CRM, payroll, AI assistant, portals, devices |

## 5. Language and localisation requirements
English, Hindi, Marathi at launch candidates; full UI strings externalised; Devanagari-capable fonts; numerals, currency and date formats per locale; mixed-language product names supported in search (transliteration); right-sized touch targets; printed documents follow the invoice language setting.

## 6. Accessibility baseline
Target WCAG 2.2 AA for web; full keyboard operation for POS and tables; visible focus; sufficient contrast; no information by colour alone; screen-reader labels; error messages tied to fields; text resize to 200%. Verified by D3505.

## 7. Research plan (not yet done)
1. Contextual visits to 5–8 agro shops across sizes (owner, cashier, keeper).
2. Farmer interviews (6–10) on communication and portal needs.
3. Review existing paper/Excel/legacy workflows (including observed concepts in the reference system).
4. Prototype tests of POS, receiving and approvals.
Outputs: validated personas, journey maps, task-time baselines, language/terminology list. Until done, treat this document as hypotheses.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3501-OD-01 | Launch languages and default | Product owner |
| D3501-OD-02 | Desktop-first POS (Windows) vs web-first | Product + Architect |
| D3501-OD-03 | Mobile scope at launch (owner app, scanner) | Product |
| D3501-OD-04 | Research budget and participants | Product owner |

## 9. Acceptance criteria
- AC-D3501-01: Personas and journeys validated by research evidence or explicitly marked unvalidated.
- AC-D3501-02: Navigation tree reviewed against permissions matrix.
- AC-D3501-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Hypothesis content authored |
