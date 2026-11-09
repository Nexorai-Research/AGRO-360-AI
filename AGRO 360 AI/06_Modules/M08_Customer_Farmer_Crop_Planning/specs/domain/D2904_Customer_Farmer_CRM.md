# D2904 — Customer / Farmer CRM

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for product/privacy review. Not approved. |
| Owner / reviewers | CRM product owner (owner); Privacy owner, Collections lead, Field operations lead |
| Sources | D2701, D2803, D3105; UC-141–160, 336–350 |
| Depends on | Platform identity; credit boundary (D2803) |
| Required before | R3 (core customer), R6 (farm/CRM depth) |

## 1. Scope
Customer and farmer profiles, households, categories, KYC documents, consent and communication preferences, interactions and field visits, complaints, groups/FPOs, territories and field officers, segments, purchase history, duplicate handling, deletion/anonymisation. Farm and crop data are in D3001.

## 2. Customer model
Customer (individual/business/dealer) with phones (normalised), village/territory, category, status, credit account link (D2803), consent records, documents. Household links farmers who share land or credit decisions. Group (FPO/cooperative) has members and optional group-level credit/exposure. Fields beyond name and phone are optional to keep counter registration fast; quick-add at POS creates a minimal record.

## 3. Rules
1. Phone is the primary lookup; uniqueness is advisory (shared phones exist) — duplicates are detected by phone + normalised name + village and offered for merge.
2. Merge: choose survivor, move children (invoices, receipts, consents, interactions), keep alias ids, audit; merging never changes ledger amounts; credit accounts combined only by explicit step.
3. Consent per purpose and channel (service messages, reminders, marketing, analytics); timestamp, source, wording version; withdrawal effective immediately and enforced at the comms and analytics boundary (UC-147, UC-346/347).
4. KYC documents stored as protected files with type, number (encrypted), expiry; visible only to permitted roles.
5. Complaints: categories, severity, SLA, owner, resolution, satisfaction rating; escalation; linked to product/batch where relevant (feeds recall and quality).
6. Interactions/visits: type, officer, date, notes, follow-up task; offline capture later.
7. Segments: rule-based (village, crop, purchase recency/value, credit status) evaluated on demand or scheduled; segments are definitions, not stored personal conclusions; no sensitive-attribute segmentation.
8. Data deletion/anonymisation (UC-160): replaces personal fields with irreversible tokens, preserves ledgers and invoices as required by retention law; blocked while legal holds or open credit exist unless policy allows.

## 4. Customer 360 view
Identity, consents, credit position, last purchases, open complaints, visits, documents, loyalty; each widget respects role permissions; loads from projections.

## 5. API and events
POST /customers, /customers/{id}:merge|anonymize; POST /customers/{id}/consents; GET /customers?phone=; events CustomerCreated, ConsentGranted, ConsentWithdrawn, ComplaintResolved, CustomerAnonymized.

## 6. Security and privacy
Personal data minimisation; role-based masking of phone/ID numbers; access logging for 360 view of sensitive fields; export controls; purpose limitation; retention schedule (D3105).

## 7. Tests
Duplicate detection and merge integrity; consent enforcement on sends; withdrawal propagation; anonymisation keeps ledgers; masking per role; segment evaluation correctness; complaint SLA timers; tenant isolation.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2904-OD-01 | Minimum mandatory customer fields | Product |
| D2904-OD-02 | Consent wording and languages | Privacy + Legal |
| D2904-OD-03 | Retention for inactive customers | Privacy |
| D2904-OD-04 | Group exposure rules | Finance |

## 9. Acceptance criteria
- AC-D2904-01: Consent is enforced at every outbound channel in tests.
- AC-D2904-02: Anonymisation leaves ledgers consistent.
- AC-D2904-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
