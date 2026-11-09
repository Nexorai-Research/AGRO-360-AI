# D3707 — User Manuals, Role Guides & Training

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored documentation plan and outlines. The manuals themselves are written when workflows are accepted (UX stable). Not approved. |
| Owner / reviewers | Documentation/training lead (owner); Product owner, UX lead, Support lead, Native-language reviewers |
| Sources | D3501, D3503, D3705, D3104; persona list |
| Depends on | Stable UX; accepted workflows |
| Required before | Customer rollout (R3–R4) |

## 1. Deliverables per role
| Guide | Audience | Core content |
|---|---|---|
| Owner guide | FA | Dashboard reading, approvals, reports, users/roles, credit and stock risk, month-end, WhatsApp/mobile alerts |
| Manager guide | BM | Day start/end, approvals, discounts, stock adjustments, counts, collections, shift reconciliation |
| Cashier guide | CA | POS billing, batch/expiry handling, discounts, split payments, credit sales, returns, printing, offline mode (later) |
| Buyer / purchase guide | PO | Suppliers, requisitions, RFQ, PO approval, price history |
| Receiver / keeper guide | IK | Goods receipt, batches/expiry, discrepancies, transfers, counts, scanner use |
| Accountant guide | AC | Vouchers, bank reconciliation, period close, GST data, registers, exports |
| Field worker guide | FO | Farmer profiles, visits, crop plans, collections, offline use |
| Admin / IT guide | FA/IT | Setup, branches, series, templates, devices, integrations, backups, support access |
| Farmer/customer guide | FM | Portal/app: bills, dues, reminders, advisories (simple, visual, local language) |
| Platform admin & support guide | SA/PS | Console, provisioning, support sessions, runbooks |

## 2. Formats and languages
Quick-start cards (one page), task-based how-to articles, short videos (screen capture with narration in Marathi/Hindi/English), in-app tips and checklists, printable laminated counter cards for POS shortcuts, FAQs, glossary (D2701 vocabulary), release-notes digests. Written for low-literacy readers: short sentences, visuals, consistent terms; native-speaker review; accessibility (captions, readable fonts).

## 3. Training programme
| Stage | Content | Method |
|---|---|---|
| Admin training | Setup, roles, series, tax config, data import | Live session + sandbox |
| Role training | Task practice per role in a sandbox tenant with realistic data | Instructor-led + hands-on |
| Day-1 support | Floor-walker/remote support during go-live | Hypercare |
| Refresher | Month-end close, new features, common mistakes | Short sessions/videos |
| Certification (optional) | Proficiency check for cashiers/accountants | Practical test |
Train-the-trainer for franchise owners with multiple branches. Sandbox tenant resets nightly; practice scenarios (sell with near-expiry batch, return, receive with discrepancy, month-end).

## 4. Content lifecycle
Owned by documentation lead; each article tied to feature IDs (D3701) and product version; written when the workflow passes UAT; updated in the release process (D3608) — a feature is not "done" without updated docs; screenshots generated from the staging build; review by support and a domain user; versioning and archive; feedback links; analytics on search terms and unhelpful articles (no personal data).

## 5. Safety-critical content
Compliance and agronomy topics link to approved sources only; no instructional content on pesticide use beyond what published knowledge items state (D3003); disclaimers reviewed by Legal.

## 6. Success measures
Time to first successful bill after training, support tickets by "how-to" category, training completion rates, quiz scores, adoption by role, article helpfulness ratings.

## 7. Tooling
Docs-as-code or knowledge-base platform, video hosting with captions, translation workflow aligned to D3104, in-app help integration.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3707-OD-01 | Languages for manuals and videos | Product |
| D3707-OD-02 | Tooling for knowledge base | Support + Engineering |
| D3707-OD-03 | Training delivery model (vendor vs customer success vs partners) | Commercial |
| D3707-OD-04 | Certification programme | Product |

## 9. Acceptance criteria
- AC-D3707-01: Each in-scope role has a guide and quick-start in launch languages before go-live.
- AC-D3707-02: Pilot users complete tasks using only the materials.
- AC-D3707-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Plan and outlines authored |
