# ADR 0014 - M11 Compliance & Tax (slice A: UC-201..206 return data, reverse charge, TDS / TCS; slice B: UC-207..212 and the V2 use cases UC-316, 317, 323..333, 335)

Status: **PROPOSED - implementation decisions awaiting owner approval.** Design record, not an approval. Sources: the M11 use-case documents (UC-201..212, UC-316..335), D3101 (legal requirements register), D3102 (tax and fiscal documents), D3103 (agri-input regulatory compliance), S03 (GST returns), ADR 0009 (M07, which uses the GST engine), ADR 0013 (M10) and the code read before this work.

M11 contains no statement of law. Every rate, threshold, section, restricted ingredient, registration requirement and rule is DATA entered by a franchise or its qualified adviser (D3101 section 6). The system shows "as configured by your administrator" and never claims compliance.

## Where it lives

`modules/compliance` (migrations `0028` slice A, `0029` slice B, on top of the GST engine and `assertSaleCompliance` that M07 already uses), API `apps/api/src/compliance.controller.ts`. M11 imports only M03, M04 and M05 (module DAG unchanged). Data that belongs to other modules comes through read ports that those modules own: `gstOutwardData` (M07, `modules/sales/src/application/gst-data.ts`) and `gstInwardData` (M06, `modules/procurement/src/application/gst-data.ts`). The API layer composes them with M11, and posts the reverse-charge journal (M11 may not import M10).

## Decisions

1. **Return data is computed, never retyped, and frozen on request.** GSTR-1, GSTR-3B and the HSN summary are built from the sales and purchase registers. A snapshot (`compliance.gst_snapshot`, versioned per type and month, checksum, immutable) freezes what was used for filing; the next snapshot lists amendments against it. A snapshot with warnings (business invoice without GSTIN, bad GSTIN, missing HSN or place of supply) is refused unless the caller acknowledges them. Filing happens outside the system.
2. **Exact decimals, sections that must add up.** Every amount is a decimal string; the GSTR-1 sections are checked against the sales register (taxable and tax) and a failed check is a warning, not a silent figure.
3. **HSN level and units are settings.** 4, 6 or 8 digits (`compliance.setting.hsn_digits`); UQC comes from the unit code through a built-in table the franchise can override. No unit mapping is claimed to be complete: unknown units show `OTH`.
4. **Input credit is configuration plus a person's decision.** Order: a person's decision on the bill, then the supplier's GSTIN (no GSTIN means not in GSTR-2B), then blocked products and categories (`compliance.itc_block`). No blocked-credit list is built in (D2708-OD-03).
5. **GSTR-2B matching** is by supplier GSTIN and invoice number (letters and digits only, any case) with a tolerance setting. Statuses: MATCHED, MISMATCH, MISSING_IN_2B, MISSING_IN_BOOKS. Import accepts the portal JSON or a CSV; the same file twice is refused by checksum. Excel files are not read.
6. **Reverse charge applicability is a rule** (unregistered supplier, one supplier, one category). The entry gets a self-invoice number from its own series (`SI-`) and appears in GSTR-3B 3.1(d). A bill that already carries tax is refused, because the tax would be counted twice. The journal (Dr 1300 / Cr 2250) is posted by the API layer; accounts 2250 and 2270 are created on first use like the M10 lazy accounts.
7. **TDS / TCS sections are effective-dated and append-only.** Rate, rate without PAN and yearly threshold are entered, never assumed. A running total per party, section code and financial year decides the deduction: nothing below the threshold, the crossing document pays on the excess, later documents in full. Documents are counted once (unique per section and document).
8. **Rules are versioned, tested and approved by a second person.** A rule has versions; a version needs passing sample cases before it is submitted, a different person approves it, it takes effect on its date, and a trigger refuses any edit once it leaves DRAFT. Rollback is activating the previous version. Every rule names its register entry (`legal_source`, D3101).
9. **Every evaluation is stored, immutably.** `compliance.evaluation_record` keeps the inputs, each decision with rule id and version, the outcome and any override. An override needs the permission, a reason, and a rule marked overridable; a trigger forbids changing or deleting a record (only the document it was made for may be attached once).
10. **Restricted ingredients are effective-dated and withdrawn, never edited.** GLOBAL entries need `compliance.restricted.global`; LOCAL entries are the franchise's own. Matching is on the ingredient name with letters and digits only. The impact report lists active products and their stock.
11. **Recalls, traces and quarantine use the ledgers.** A recall's found, sold and returned units come from stock movements and sales lines; the trace must reconcile to the movements of the batch or it reports the difference. Customers are masked unless the caller holds `compliance.trace.pii`. Quarantine uses M05 `blockBatch` / `unblockBatch`; release needs someone other than the requester (service and database CHECK).
12. **Safety incidents keep counts, not people.** No names or health details are stored; reads are audited; access is a separate permission.
13. **Documents are references.** Licences, registrations, authorisation letters, SDS and evidence hold a reference (shelf, scan id, URL), not a file, until the storage decision. Evidence packs are generated ZIP files with a checksum manifest, frozen in `compliance.evidence_pack`.
14. **Module boundaries.** M11 reads sales, procurement and inventory tables in SQL for trace, recalls and registers where a port would be cleaner (CR-70); stock deductions and write-offs come in as callbacks the API layer supplies.

## Open decisions (owner and advisers)

- **Tax-adviser review** of the engine, the place-of-supply reading and the return layouts (CR-029, M07-OD-03); the GSTR-1 JSON must be checked against the current published schema before production use (CR-65).
- **GSP provider for e-invoice and e-way bill** (UC-137 / 138): no adapter is built, and nothing is promised until official access and credentials exist (D3102 section 7).
- **TDS is not posted to the ledger** (M06-OD-09, CR-66): treatment on the supplier payable is open.
- **Blocked-credit rules** (D2708-OD-03), reverse-charge applicability, TDS / TCS sections and rates: nothing is pre-filled.
- **Regulated classes, non-overridable outcomes, register formats per state, customer documents for restricted sales** (D3103-OD-01..04).
- **File storage** for documents (M03-OD-03) and **scheduled alert runs** and delivery (M14 / M16).
- **M04 interim banned-ingredient flag** stays and keeps blocking until the sale and purchase paths call M11 (CR-32, CR-68).

## Not built (and why)

- E-invoice (IRN) and e-way bill generation, cess, set-off between GST heads, filing of any return.
- Excel (.xlsx) import and export; PDF; manufacturer authenticity services.
- Calls from the sale and purchase finalise paths to the rule evaluator, restricted ingredients, registrations and seed lots (CR-68), and the subsidized fertilizer record (UC-130 / UC-064).
- Scheduled expiry alerts and message delivery.
