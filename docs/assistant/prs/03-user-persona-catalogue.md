# 03 User Persona Catalogue

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

System roles verified in `modules/identity/src/domain/identity.ts` (`SYSTEM_ROLES`): Franchise Admin, Branch Manager, Cashier, Inventory Keeper, Purchase Officer, Accountant, HR Manager, Field Officer, Auditor. Personas in the request that have no role are marked PROPOSED. The product scope is the AGRO 360 AI agro-retail platform only (owner decision of 2026-11-18); no other business vertical is covered.

**Finding:** only Franchise Admin, Branch Manager, Inventory Keeper, Purchase Officer and Accountant hold `ai.assistant.use`. Cashier, HR Manager, Field Officer and Auditor do not. Because the chat route requires only `identity.session.view` today, they can chat, but if chat were tied to `ai.assistant.use` they would lose it. This is decision PD-05.

| ID    | Persona                  | Role mapping                                                                   | Status                                                        |
| ----- | ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| PE-01 | Business Owner           | Franchise Admin (`franchise_admin`, 235 permissions)                           | VERIFIED role; no separate 'owner' role exists                |
| PE-02 | Business Administrator   | Franchise Admin                                                                | VERIFIED role (same as PE-01)                                 |
| PE-03 | Branch Manager           | Branch Manager (`branch_manager`, 93 permissions)                              | VERIFIED                                                      |
| PE-04 | Shop Manager             | no distinct role; served by Branch Manager or Cashier                          | PROPOSED persona, no role                                     |
| PE-05 | Accountant               | Accountant (`accountant`, 74 permissions)                                      | VERIFIED                                                      |
| PE-06 | Sales Executive          | no distinct role; closest are Cashier and Field Officer                        | PROPOSED persona, no role                                     |
| PE-07 | Inventory Manager        | Inventory Keeper (`inventory_keeper`, 34 permissions)                          | VERIFIED (name differs)                                       |
| PE-08 | Purchase Manager         | Purchase Officer (`purchase_officer`, 23 permissions)                          | VERIFIED (name differs)                                       |
| PE-09 | Retail Operator          | Cashier (`cashier`, 27 permissions)                                            | VERIFIED (name differs)                                       |
| PE-10 | Enterprise Administrator | platform-level administration (M01 platform controllers), not a franchise role | VERIFIED platform surface; assistant-reachable: NO (proposed) |
| PE-11 | Other authorized users   | HR Manager (17), Field Officer (22), Auditor (22); farmers via portal token    | VERIFIED roles; farmer use is an open decision                |

## PE-01 Business Owner

| Field                           | Content                                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                          | VERIFIED role; no separate 'owner' role exists                                                                                                        |
| Responsibilities                | Runs the franchise; oversees sales, stock, money, people; approves recommendations                                                                    |
| Business objectives             | Profit, cash control, no stock-outs or expiry loss, trusted staff actions                                                                             |
| Information requirements        | Daily sales, cash, receivables, stock risk, branch comparison, alerts                                                                                 |
| Permitted interactions          | Read all permitted data; prepare drafts; execute confirmed actions within granted permissions; administer assistant switches (`ai.governance.manage`) |
| Expected assistant capabilities | Weekly summary, anomaly and risk notices, explain figures, branch comparison, prepare purchase and collection work                                    |
| Restrictions                    | Cannot use platform-level functions; cannot bypass second-approver rules                                                                              |
| Approval authority              | Decides AI recommendations (`ai.recommendation.decide`); governance (`ai.governance.manage`) [V]                                                      |
| Main use cases                  | AUC-01, AUC-03, AUC-04, AUC-07, AUC-08, AUC-11, AUC-12, AUC-13, AUC-14, AUC-15, AUC-18, AUC-19, AUC-20, AUC-22, AUC-23, AUC-24, AUC-25, AUC-26        |

## PE-02 Business Administrator

| Field                           | Content                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Status                          | VERIFIED role (same as PE-01)                                                                          |
| Responsibilities                | Configures users, roles, branches, integrations and assistant settings                                 |
| Business objectives             | Correct setup, safe access, healthy integrations                                                       |
| Information requirements        | Users and roles, sync and integration health, audit and AI usage                                       |
| Permitted interactions          | Read configuration; prepare changes; execute only confirmed admin actions the role holds               |
| Expected assistant capabilities | Find settings, explain permissions, summarise integration and audit status                             |
| Restrictions                    | No platform tenancy functions; no secret handling by voice or text                                     |
| Approval authority              | As Franchise Admin [V]; same role as PE-01                                                             |
| Main use cases                  | AUC-07, AUC-08, AUC-12, AUC-13, AUC-14, AUC-15, AUC-18, AUC-19, AUC-20, AUC-22, AUC-23, AUC-24, AUC-25 |

## PE-03 Branch Manager

| Field                           | Content                                                                                                                                                                                                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                          | VERIFIED                                                                                                                                                                                                                                                             |
| Responsibilities                | Runs one or more branches: stock, staff, approvals, customer service                                                                                                                                                                                                 |
| Business objectives             | Branch sales target, stock health, collections, staff productivity                                                                                                                                                                                                   |
| Information requirements        | Branch sales, stock, expiry, reorder, receivables, attendance, alerts                                                                                                                                                                                                |
| Permitted interactions          | Read within branch scope; prepare reorder and transfer drafts; execute confirmed actions allowed to the role                                                                                                                                                         |
| Expected assistant capabilities | Daily branch briefing, expiry and reorder advice, collection priorities, explain stock movement                                                                                                                                                                      |
| Restrictions                    | Branch scope only; no other branch data                                                                                                                                                                                                                              |
| Approval authority              | Approves stock adjustments, purchase orders, goods-receipt exceptions, batch extensions, AI recommendations [V `inventory.adjust.approve`, `purchase.order.approve`, `purchase.grn.approve_exception`, `inventory.batch.extend.approve`, `ai.recommendation.decide`] |
| Main use cases                  | AUC-01, AUC-02, AUC-03, AUC-04, AUC-05, AUC-07, AUC-08, AUC-09, AUC-10, AUC-11, AUC-12, AUC-13, AUC-14, AUC-15, AUC-18, AUC-19, AUC-20, AUC-21, AUC-24, AUC-25                                                                                                       |

## PE-04 Shop Manager

| Field                           | Content                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| Status                          | PROPOSED persona, no role                                                              |
| Responsibilities                | Looks after the shop floor day to day (proposed persona)                               |
| Business objectives             | Smooth counter, accurate stock, happy customers                                        |
| Information requirements        | Stock, prices, customer dues, today's sales                                            |
| Permitted interactions          | As the role it is assigned (Branch Manager or Cashier)                                 |
| Expected assistant capabilities | Quick stock and price lookup, customer dues, find screens                              |
| Restrictions                    | No distinct role exists; inherits the assigned role's limits                           |
| Approval authority              | Only what the assigned role holds [U]                                                  |
| Main use cases                  | AUC-07, AUC-08, AUC-12, AUC-13, AUC-14, AUC-15, AUC-18, AUC-19, AUC-20, AUC-24, AUC-25 |

## PE-05 Accountant

| Field                           | Content                                                                                                                                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                          | VERIFIED                                                                                                                                                                                                        |
| Responsibilities                | Books, bills, tax, payables, credit terms                                                                                                                                                                       |
| Business objectives             | Accurate books, timely tax and payables, controlled credit                                                                                                                                                      |
| Information requirements        | Payables ageing, receivables, tax summary, cash position, bills                                                                                                                                                 |
| Permitted interactions          | Read finance data; prepare bills and vouchers as drafts; execute only confirmed actions the role holds                                                                                                          |
| Expected assistant capabilities | Payables and tax summaries, invoice scan to draft bill, customer statement, ageing explanation                                                                                                                  |
| Restrictions                    | No autonomous posting; accounting entry content is typed by a person                                                                                                                                            |
| Approval authority              | Holds bill override and credit limit and terms management [V `purchase.bill.override`, `credit.limit.manage`, `credit.terms.manage`]; no approval authority for AI recommendations [V: only `ai.assistant.use`] |
| Main use cases                  | AUC-01, AUC-04, AUC-07, AUC-08, AUC-10, AUC-12, AUC-13, AUC-14, AUC-15, AUC-17, AUC-18, AUC-19, AUC-20, AUC-21, AUC-22, AUC-24, AUC-25, AUC-26                                                                  |

## PE-06 Sales Executive

| Field                           | Content                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| Status                          | PROPOSED persona, no role                                                              |
| Responsibilities                | Sells and visits customers (proposed persona)                                          |
| Business objectives             | Sales, collections, relationships                                                      |
| Information requirements        | Customer history, prices, stock, dues                                                  |
| Permitted interactions          | As assigned role (Cashier or Field Officer)                                            |
| Expected assistant capabilities | Customer lookup, stock check, dues, price lookup                                       |
| Restrictions                    | No distinct role exists; territory limits for Field Officer                            |
| Approval authority              | None beyond the assigned role [U]                                                      |
| Main use cases                  | AUC-07, AUC-08, AUC-12, AUC-13, AUC-14, AUC-15, AUC-18, AUC-19, AUC-20, AUC-24, AUC-25 |

## PE-07 Inventory Manager

| Field                           | Content                                                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Status                          | VERIFIED (name differs)                                                                                                                |
| Responsibilities                | Receives, stores and counts stock; maintains products and batches                                                                      |
| Business objectives             | Accurate stock, no expiry loss, compliance records                                                                                     |
| Information requirements        | Stock by batch, expiry, reorder, movements, compliance                                                                                 |
| Permitted interactions          | Read stock; prepare adjustments and reorder drafts; execute confirmed actions held                                                     |
| Expected assistant capabilities | Expiry list, reorder advice, why stock moved, label scan, shelf check                                                                  |
| Restrictions                    | No stock adjustment approval; negative stock blocked by the system                                                                     |
| Approval authority              | Creates adjustments (`inventory.adjust.create`); approval belongs to Branch Manager [V]                                                |
| Main use cases                  | AUC-02, AUC-05, AUC-06, AUC-07, AUC-08, AUC-11, AUC-12, AUC-13, AUC-14, AUC-15, AUC-16, AUC-17, AUC-18, AUC-19, AUC-20, AUC-24, AUC-25 |

## PE-08 Purchase Manager

| Field                           | Content                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Status                          | VERIFIED (name differs)                                                                                                |
| Responsibilities                | Buys from suppliers; manages orders, bills, returns                                                                    |
| Business objectives             | Right stock at right cost and time                                                                                     |
| Information requirements        | Supplier ledger, prices history, requisitions, order status, payables                                                  |
| Permitted interactions          | Read purchasing data; prepare requisitions and returns as drafts; execute confirmed actions held                       |
| Expected assistant capabilities | Reorder to requisition draft, supplier price anomalies, invoice scan, order status                                     |
| Restrictions                    | Cannot approve own high-value orders if the module requires approval [U]                                               |
| Approval authority              | Creates orders and bills; approval of orders belongs to Branch Manager [V]                                             |
| Main use cases                  | AUC-04, AUC-06, AUC-07, AUC-08, AUC-12, AUC-13, AUC-14, AUC-15, AUC-16, AUC-17, AUC-18, AUC-19, AUC-20, AUC-24, AUC-25 |

## PE-09 Retail Operator

| Field                           | Content                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Status                          | VERIFIED (name differs)                                                                                                |
| Responsibilities                | Bills and takes payments at the counter (Cashier)                                                                      |
| Business objectives             | Fast, correct billing and receipts                                                                                     |
| Information requirements        | Product price and stock, customer dues, own sales                                                                      |
| Permitted interactions          | Read products, stock, customers; add customer; record receipt (`customer.create`, `receipt.create`) with confirmation  |
| Expected assistant capabilities | Find product and price, check stock, customer dues, add customer, record payment                                       |
| Restrictions                    | Role has no `ai.assistant.use` today [V]; no cost, margin or finance data                                              |
| Approval authority              | None [V]                                                                                                               |
| Main use cases                  | AUC-02, AUC-03, AUC-07, AUC-08, AUC-09, AUC-10, AUC-12, AUC-13, AUC-14, AUC-15, AUC-18, AUC-19, AUC-20, AUC-24, AUC-25 |

## PE-10 Enterprise Administrator

| Field                           | Content                                                              |
| ------------------------------- | -------------------------------------------------------------------- |
| Status                          | VERIFIED platform surface; assistant-reachable: NO (proposed)        |
| Responsibilities                | Operates the whole platform across franchises (not a franchise role) |
| Business objectives             | Platform health and tenant lifecycle                                 |
| Information requirements        | n/a for assistant                                                    |
| Permitted interactions          | Not assistant-reachable (proposed)                                   |
| Expected assistant capabilities | None in scope                                                        |
| Restrictions                    | Assistant must never expose platform administration                  |
| Approval authority              | Platform controls outside the assistant [V controllers exist]        |
| Main use cases                  |                                                                      |

## PE-11 Other authorized users

| Field                           | Content                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Status                          | VERIFIED roles; farmer use is an open decision                                                                                  |
| Responsibilities                | HR Manager, Field Officer, Auditor; possibly farmers via portal                                                                 |
| Business objectives             | People administration, field work, independent review                                                                           |
| Information requirements        | Attendance and leave (HR); farms, crops, advice cases (Field); read-only evidence (Auditor)                                     |
| Permitted interactions          | HR: attendance, leave, advances; Field: customer create, household and plan management, application records; Auditor: view only |
| Expected assistant capabilities | HR summaries without pay data; field customer help and crop knowledge; auditor read and explain                                 |
| Restrictions                    | HR, Field Officer and Auditor lack `ai.assistant.use` today [V]; farmer use is undecided (PD-14)                                |
| Approval authority              | HR approves leave (`hr.leave.approve`) [V]                                                                                      |
| Main use cases                  | AUC-07, AUC-08, AUC-09, AUC-12, AUC-13, AUC-14, AUC-15, AUC-18, AUC-19, AUC-20, AUC-24, AUC-25                                  |
