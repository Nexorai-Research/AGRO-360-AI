# 07 Business Intelligence Requirements

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

Only capabilities backed by existing modules are marked deliverable; others state their gap. Each capability lists the ten required elements.

## BI-01 Sales intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Know what sold, where, to whom, and how it compares                                                                   |
| 2 User persona            | PE-01, PE-03, PE-05                                                                                                   |
| 3 User stories            | As an owner I want today's sales by branch; as a branch manager I want the top products this week                     |
| 4 Functional requirements | FR-BIZ-01..03                                                                                                         |
| 5 Input requirements      | Period, branch, payment mode, invoice number, customer                                                                |
| 6 Expected outputs        | Figures with source and time; comparison to prior period                                                              |
| 7 Business rules          | Cancelled documents excluded as the register defines; branch scope                                                    |
| 8 Permission requirements | `reports.sales` or sales view; branch scope                                                                           |
| 9 Exception scenarios     | No data in period; report unavailable                                                                                 |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Totals by period, branch, payment mode; invoice lookup; top products and customers                                    |
| Modules                   | M07, M13                                                                                                              |
| Verified state            | EXISTS: sales register and invoice search                                                                             |

## BI-02 Purchase intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Know what is on order, owed and at what price                                                                         |
| 2 User persona            | PE-08, PE-05                                                                                                          |
| 3 User stories            | As a purchase officer I want pending orders; as an accountant I want payables due                                     |
| 4 Functional requirements | FR-BIZ-04, FR-BIZ-05, FR-BIZ-14                                                                                       |
| 5 Input requirements      | Supplier, period, product                                                                                             |
| 6 Expected outputs        | Lists with due dates and flags                                                                                        |
| 7 Business rules          | Payables per supplier ledger; anomalies compare to history                                                            |
| 8 Permission requirements | Purchase view permissions                                                                                             |
| 9 Exception scenarios     | Aggregate PO/GRN read port is missing so status is limited                                                            |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Order status, payables ageing, price anomaly flags                                                                    |
| Modules                   | M06, M15                                                                                                              |
| Verified state            | PARTLY: payables yes, PO/GRN aggregate no                                                                             |

## BI-03 Inventory intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Avoid stock-outs and expiry loss                                                                                      |
| 2 User persona            | PE-03, PE-07, PE-08                                                                                                   |
| 3 User stories            | As an inventory manager I want items expiring in 60 days; I want to know what to reorder                              |
| 4 Functional requirements | FR-BIZ-06..09, FR-BIZ-22                                                                                              |
| 5 Input requirements      | Product, branch, horizon                                                                                              |
| 6 Expected outputs        | Quantities, batches, risk, action with basis                                                                          |
| 7 Business rules          | Insufficient data is stated, not invented; seasonal baseline first                                                    |
| 8 Permission requirements | Inventory view; forecast permissions                                                                                  |
| 9 Exception scenarios     | Product ambiguous; no history                                                                                         |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Stock position, expiry risk, reorder advice, movement explanation, forecast explanation                               |
| Modules                   | M05, M15                                                                                                              |
| Verified state            | EXISTS                                                                                                                |

## BI-04 Customer intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Know customers, their dues and behaviour                                                                              |
| 2 User persona            | PE-01, PE-03, PE-09                                                                                                   |
| 3 User stories            | As a cashier I want a customer's dues; as a manager I want churn risk                                                 |
| 4 Functional requirements | FR-BIZ-10..12                                                                                                         |
| 5 Input requirements      | Name, mobile, id, territory                                                                                           |
| 6 Expected outputs        | Summary within permission                                                                                             |
| 7 Business rules          | Personal fields only with permission; territory scope                                                                 |
| 8 Permission requirements | `customer.view`, territory                                                                                            |
| 9 Exception scenarios     | Ambiguous names; denied personal data                                                                                 |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Search, 360 summary, ageing, churn and collection priority                                                            |
| Modules                   | M08, M09, M15                                                                                                         |
| Verified state            | EXISTS                                                                                                                |

## BI-05 Supplier intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Know supplier balances and reliability                                                                                |
| 2 User persona            | PE-05, PE-08                                                                                                          |
| 3 User stories            | As an accountant I want what we owe a supplier                                                                        |
| 4 Functional requirements | FR-BIZ-13, FR-BIZ-14                                                                                                  |
| 5 Input requirements      | Supplier, period                                                                                                      |
| 6 Expected outputs        | Ledger summary                                                                                                        |
| 7 Business rules          | Bank details never read aloud or shown                                                                                |
| 8 Permission requirements | Supplier ledger view                                                                                                  |
| 9 Exception scenarios     | Supplier ambiguity                                                                                                    |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Supplier ledger and balance; price history flags                                                                      |
| Modules                   | M06                                                                                                                   |
| Verified state            | PARTLY                                                                                                                |

## BI-06 Financial intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Know cash, tax and compliance position                                                                                |
| 2 User persona            | PE-01, PE-05                                                                                                          |
| 3 User stories            | As an owner I want the cash position; as an accountant, the tax summary                                               |
| 4 Functional requirements | FR-BIZ-15, FR-BIZ-16                                                                                                  |
| 5 Input requirements      | As-of date, branch                                                                                                    |
| 6 Expected outputs        | Position with provenance and freshness                                                                                |
| 7 Business rules          | Periods locked in the database; figures from governed reports                                                         |
| 8 Permission requirements | Finance and tax view permissions                                                                                      |
| 9 Exception scenarios     | Projection stale: marked stale                                                                                        |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Cash and bank position, tax summary, open compliance alerts                                                           |
| Modules                   | M10, M11, M13                                                                                                         |
| Verified state            | EXISTS                                                                                                                |

## BI-07 Credit and interest intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Control credit exposure and collections                                                                               |
| 2 User persona            | PE-05, PE-03                                                                                                          |
| 3 User stories            | As an accountant I want a customer's limit, terms and exposure                                                        |
| 4 Functional requirements | FR-BIZ-11, FR-BIZ-12, FR-BIZ-17                                                                                       |
| 5 Input requirements      | Customer                                                                                                              |
| 6 Expected outputs        | Exposure view                                                                                                         |
| 7 Business rules          | Limits and terms as configured; no change by assistant                                                                |
| 8 Permission requirements | Credit view permissions                                                                                               |
| 9 Exception scenarios     | Interest not exposed by module: state so                                                                              |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Credit limit, terms, exposure, ageing, interest where the module exposes it                                           |
| Modules                   | M09                                                                                                                   |
| Verified state            | PARTLY: interest exposure unverified [U]                                                                              |

## BI-08 Operational intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | See what needs attention now                                                                                          |
| 2 User persona            | ALL by permission                                                                                                     |
| 3 User stories            | As a manager I want open alerts                                                                                       |
| 4 Functional requirements | FR-BIZ-18, FR-PRO-*                                                                                                   |
| 5 Input requirements      | Status, severity                                                                                                      |
| 6 Expected outputs        | Prioritised list                                                                                                      |
| 7 Business rules          | Audience by permission and scope                                                                                      |
| 8 Permission requirements | Alert view                                                                                                            |
| 9 Exception scenarios     | None open: say so                                                                                                     |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Alerts, tasks, risk signals, sync and job status                                                                      |
| Modules                   | M13, M15, M16                                                                                                         |
| Verified state            | EXISTS                                                                                                                |

## BI-09 Employee intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Understand attendance and leave without exposing pay                                                                  |
| 2 User persona            | PE-11 (HR), PE-03                                                                                                     |
| 3 User stories            | As HR I want today's attendance                                                                                       |
| 4 Functional requirements | FR-BIZ-19                                                                                                             |
| 5 Input requirements      | Date, branch                                                                                                          |
| 6 Expected outputs        | Summary counts                                                                                                        |
| 7 Business rules          | Salary, identity numbers never returned                                                                               |
| 8 Permission requirements | HR view permissions                                                                                                   |
| 9 Exception scenarios     | Personal data requested: refuse                                                                                       |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Attendance and leave summaries                                                                                        |
| Modules                   | M12                                                                                                                   |
| Verified state            | PARTLY: personal data rules to confirm [U]                                                                            |

## BI-10 Branch intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Compare branch performance                                                                                            |
| 2 User persona            | PE-01, PE-02                                                                                                          |
| 3 User stories            | As an owner I want branches side by side                                                                              |
| 4 Functional requirements | FR-BIZ-20                                                                                                             |
| 5 Input requirements      | Branches, period                                                                                                      |
| 6 Expected outputs        | Side-by-side table                                                                                                    |
| 7 Business rules          | Scope applies                                                                                                         |
| 8 Permission requirements | All-branch scope                                                                                                      |
| 9 Exception scenarios     | Single-branch user: own only                                                                                          |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Branch comparison of sales, stock, receivables                                                                        |
| Modules                   | M13, M15                                                                                                              |
| Verified state            | EXISTS (cross-branch engine)                                                                                          |

## BI-11 Business performance intelligence

| Element                   | Content                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Business objective      | Understand overall health and drivers                                                                                 |
| 2 User persona            | PE-01, PE-02                                                                                                          |
| 3 User stories            | As an owner I want a weekly summary                                                                                   |
| 4 Functional requirements | FR-BIZ-21                                                                                                             |
| 5 Input requirements      | Period                                                                                                                |
| 6 Expected outputs        | Narrative with figures and sources                                                                                    |
| 7 Business rules          | Estimates labelled; no figure without source                                                                          |
| 8 Permission requirements | Reports permissions                                                                                                   |
| 9 Exception scenarios     | Missing sources shown as missing                                                                                      |
| 10 Acceptance criteria    | Each listed requirement's acceptance statement in `04`; figures equal the owner module's report for identical filters |
| Capabilities              | Weekly summary, health indicators, drivers, limitations                                                               |
| Modules                   | M13, M15                                                                                                              |
| Verified state            | EXISTS (weekly insights, health score)                                                                                |

## Requirements table

| ID        | The assistant shall                                                                                  | Release | State             | Personas                | Modules | Security    | Use cases | Test   | Acceptance                                                                             |
| --------- | ---------------------------------------------------------------------------------------------------- | ------- | ----------------- | ----------------------- | ------- | ----------- | --------- | ------ | -------------------------------------------------------------------------------------- |
| FR-BIZ-01 | Report sales totals by period, branch and payment mode from governed reports                         | MVP     | Exists [V]        | PE-01,PE-02,PE-03,PE-05 | M07,M13 | SR-12       | AUC-01    | IT,EV  | Totals equal the sales register for the same filters                                   |
| FR-BIZ-02 | Find an invoice by number, customer and dates                                                        | MVP     | Exists [V]        | PE-01,PE-03,PE-05,PE-09 | M07     | SR-12       | AUC-01    | IT     | Result limited to scope; at most the existing row cap                                  |
| FR-BIZ-03 | Report top products and customers for a period                                                       | R1      | Partly exists [V] | PE-01,PE-03             | M07,M13 | SR-12       | AUC-22    | IT     | Ranking equals the report for the same period                                          |
| FR-BIZ-04 | Report payables ageing and due supplier bills                                                        | MVP     | Exists [V]        | PE-05,PE-08             | M06     | SR-12       | AUC-04    | IT     | Equals the payables report                                                             |
| FR-BIZ-05 | Report purchase order status and pending receipts                                                    | R1      | Partly exists [V] | PE-08,PE-07             | M06     | SR-12       | AUC-16    | IT     | Matches purchase order list; limitation stated while an aggregate read port is missing |
| FR-BIZ-06 | Report stock position by product and branch                                                          | MVP     | Exists [V]        | PE-03,PE-07,PE-09       | M05     | SR-12       | AUC-02    | IT     | Equals the stock view for the same filters                                             |
| FR-BIZ-07 | Report batches near expiry with risk and suggested action                                            | MVP     | Exists [V]        | PE-03,PE-07             | M05,M15 | SR-12       | AUC-05    | IT     | Uses the expiry-risk engine; shows basis                                               |
| FR-BIZ-08 | Give reorder advice with the basis, or say data is insufficient                                      | MVP     | Exists [V]        | PE-07,PE-08             | M05,M15 | SR-12       | AUC-06    | IT,EV  | No advice without data; basis shown                                                    |
| FR-BIZ-09 | Explain why stock of a product moved over a period with the documents behind it                      | MVP     | Exists [V]        | PE-03,PE-07             | M05,M15 | SR-12       | AUC-11    | IT     | Explanation lists movements with document references                                   |
| FR-BIZ-10 | Search customers and show a customer summary the role may see                                        | MVP     | Exists [V]        | PE-01,PE-03,PE-09,PE-11 | M08     | SR-06,SR-12 | AUC-03    | IT,SEC | Personal fields shown only with permission                                             |
| FR-BIZ-11 | Report customer outstanding and ageing                                                               | MVP     | Exists [V]        | PE-01,PE-03,PE-05       | M09     | SR-12       | AUC-04    | IT     | Equals receivables ageing                                                              |
| FR-BIZ-12 | Rank customers for collection and flag churn and credit risk                                         | R1      | Exists [V]        | PE-03,PE-05             | M09,M15 | SR-06       | AUC-04    | IT     | Uses existing engines; shows factors                                                   |
| FR-BIZ-13 | Show a supplier ledger and balance                                                                   | R1      | Partly exists [V] | PE-05,PE-08             | M06     | SR-12       | AUC-04    | IT     | Equals supplier ledger                                                                 |
| FR-BIZ-14 | Flag supplier price anomalies against history                                                        | R1      | Exists [V]        | PE-08                   | M06,M15 | SR-12       | AUC-06    | IT     | Flags show the compared prices                                                         |
| FR-BIZ-15 | Report cash and bank position from the finance context                                               | MVP     | Exists [V]        | PE-01,PE-05             | M10,M13 | SR-12       | AUC-01    | IT     | Matches the finance position report                                                    |
| FR-BIZ-16 | Summarise tax position and open compliance alerts                                                    | R1      | Exists [V]        | PE-05                   | M11     | SR-12       | AUC-22    | IT     | Matches tax summary and alerts                                                         |
| FR-BIZ-17 | Show a customer's credit limit, terms and exposure and interest accrued where the module supports it | R1      | Partly exists [V] | PE-05,PE-03             | M09     | SR-06,SR-12 | AUC-04    | IT     | Values equal M09; interest only if M09 exposes it                                      |
| FR-BIZ-18 | List open alerts and tasks with severity                                                             | MVP     | Exists [V]        | ALL                     | M13,M15 | SR-12       | AUC-18    | IT     | Equals alert list for the role                                                         |
| FR-BIZ-19 | Summarise attendance and leave without exposing salary or personal data                              | R1      | Partly exists [V] | PE-11                   | M12     | SR-06       | AUC-22    | IT,SEC | No salary or identity number in output                                                 |
| FR-BIZ-20 | Compare branches on sales, stock and receivables                                                     | R1      | Exists [V]        | PE-01,PE-02             | M13,M15 | SR-12       | AUC-23    | IT     | Figures equal per-branch reports                                                       |
| FR-BIZ-21 | Give a weekly business summary and health indicators with drivers                                    | R1      | Exists [V]        | PE-01,PE-02             | M13,M15 | SR-06       | AUC-22    | IT,EV  | Every figure traceable; limitations stated                                             |
| FR-BIZ-22 | Produce a forecast explanation and accuracy for a product and branch                                 | R1      | Exists [V]        | PE-07,PE-08             | M15     | SR-12       | AUC-11    | IT     | Equals the forecast engine output                                                      |
| FR-BIZ-23 | Answer product questions from approved knowledge with citations                                      | R1      | New [P]           | ALL                     | M15     | SR-07       | AUC-20    | EV     | Cites approved sources or declines                                                     |
