# 14 Use Case Catalogue

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

26 use cases, IDs `AUC-nn` (prefixed to avoid clashing with the existing `UC-nnn` numbering of the specification pack). Releases: MVP 15, R1 11. Existing related use cases [V]: UC-249 (business assistant chat), UC-264 (multilingual search), UC-265 (voice input), UC-266 (invoice OCR), UC-269 (AI actions), UC-270 (governance), UC-390 (decision provenance).

## AUC-01 Ask for sales (MVP)

| Field                 | Content                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | Ask for sales                                                                                                                                 |
| Actor                 | PE-01, PE-03, PE-05                                                                                                                           |
| Preconditions         | Signed in; role may view sales reports                                                                                                        |
| Trigger               | Person asks, for example, how much did we sell today / aaj ki sale kitni hui                                                                  |
| Main flow             | Assistant identifies period and branch; reads the governed sales report; answers with total, count, payment-mode split, as-of time and source |
| Alternative flows     | Period missing: ask; branch-limited user: only own branches; compare with yesterday on request                                                |
| Exception flows       | No permission: refuse naming the missing capability; report unavailable: say so                                                               |
| Business rules        | Totals come from the sales register; cancelled documents excluded as the report defines                                                       |
| Security requirements | SR-12; no personal data in answer                                                                                                             |
| Expected outcome      | Correct figures with source and time                                                                                                          |
| Acceptance criteria   | Total equals sales register for the same filters; wording states as-of time                                                                   |
| Requirements          | FR-CNV-01, FR-CNV-05, FR-CNV-06, FR-TXT-01, FR-TXT-02, FR-VIS-06, FR-CTX-05, FR-MEM-01, FR-BIZ-01, FR-BIZ-02, FR-BIZ-15, FR-UX-02             |

## AUC-02 Check stock of a product (MVP)

| Field                 | Content                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Name                  | Check stock of a product                                                                                            |
| Actor                 | PE-03, PE-07, PE-09                                                                                                 |
| Preconditions         | Signed in; may view inventory                                                                                       |
| Trigger               | Asks for stock of a product (name, alias or Hinglish)                                                               |
| Main flow             | Resolve product via search; read stock for the branch scope; answer quantity per unit, branch, and batches if asked |
| Alternative flows     | Several matches: list and ask; zero stock: say so and offer reorder advice                                          |
| Exception flows       | Product not found: say so; inventory unreadable: report error                                                       |
| Business rules        | Quantities exact decimals; units as in catalogue                                                                    |
| Security requirements | SR-12                                                                                                               |
| Expected outcome      | Correct stock with branch                                                                                           |
| Acceptance criteria   | Quantities equal inventory view                                                                                     |
| Requirements          | FR-BIZ-06                                                                                                           |

## AUC-03 Find a customer and see outstanding (MVP)

| Field                 | Content                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| Name                  | Find a customer and see outstanding                                                                 |
| Actor                 | PE-01, PE-03, PE-09                                                                                 |
| Preconditions         | May view customers                                                                                  |
| Trigger               | Asks for a customer by name or mobile                                                               |
| Main flow             | Resolve candidates; confirm the right one if several; show summary and outstanding the role may see |
| Alternative flows     | Territory-limited role: only own territory                                                          |
| Exception flows       | Not found; denied kind shown as denied                                                              |
| Business rules        | Personal fields only with permission                                                                |
| Security requirements | SR-06, SR-12                                                                                        |
| Expected outcome      | Right customer, minimal data                                                                        |
| Acceptance criteria   | Ambiguity asked; personal fields absent without permission                                          |
| Requirements          | FR-CNV-03, FR-CTX-02, FR-CTX-07, FR-BIZ-10, FR-LNG-04                                               |

## AUC-04 Receivables, payables and collection priority (MVP)

| Field                 | Content                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| Name                  | Receivables, payables and collection priority                                                      |
| Actor                 | PE-01, PE-03, PE-05, PE-08                                                                         |
| Preconditions         | Role may view receivables or payables                                                              |
| Trigger               | Asks who owes us / what do we owe                                                                  |
| Main flow             | Read ageing; for receivables rank by collection priority with factors; for payables list due bills |
| Alternative flows     | Filter by branch or age band                                                                       |
| Exception flows       | Engine lacks data: say insufficient data                                                           |
| Business rules        | Ranking is advisory; no message is sent                                                            |
| Security requirements | SR-12                                                                                              |
| Expected outcome      | Prioritised list with reasons                                                                      |
| Acceptance criteria   | Lists equal ageing reports                                                                         |
| Requirements          | FR-BIZ-04, FR-BIZ-11, FR-BIZ-12, FR-BIZ-13, FR-BIZ-17                                              |

## AUC-05 Expiring stock and suggested action (MVP)

| Field                 | Content                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------- |
| Name                  | Expiring stock and suggested action                                                     |
| Actor                 | PE-03, PE-07                                                                            |
| Preconditions         | May view batches                                                                        |
| Trigger               | Asks what expires soon                                                                  |
| Main flow             | Read expiry risk; list batches with days left, exposure and suggested action with basis |
| Alternative flows     | Offer a return draft later (R1)                                                         |
| Exception flows       | No batches: say none                                                                    |
| Business rules        | Advice only; nothing changes                                                            |
| Security requirements | SR-12                                                                                   |
| Expected outcome      | Actionable list                                                                         |
| Acceptance criteria   | List equals expiry engine output                                                        |
| Requirements          | FR-BIZ-07                                                                               |

## AUC-06 Reorder advice (MVP)

| Field                 | Content                                                                              |
| --------------------- | ------------------------------------------------------------------------------------ |
| Name                  | Reorder advice                                                                       |
| Actor                 | PE-07, PE-08                                                                         |
| Preconditions         | May view inventory and forecasts                                                     |
| Trigger               | Asks what to reorder                                                                 |
| Main flow             | Read reorder advice per product and branch with basis; or state data is insufficient |
| Alternative flows     | Explain on request                                                                   |
| Exception flows       | Insufficient history: say so, never invent                                           |
| Business rules        | Seasonal baseline first; insufficient-data state is honoured                         |
| Security requirements | SR-12                                                                                |
| Expected outcome      | Advice with basis                                                                    |
| Acceptance criteria   | No advice without data                                                               |
| Requirements          | FR-BIZ-08, FR-BIZ-14                                                                 |

## AUC-07 Navigate and find features (MVP)

| Field                 | Content                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| Name                  | Navigate and find features                                                                      |
| Actor                 | ALL                                                                                             |
| Preconditions         | Signed in                                                                                       |
| Trigger               | Asks to open a screen or where to find something                                                |
| Main flow             | Match against screens the role may open; navigate or explain the path; highlight the control    |
| Alternative flows     | Several matches: ask                                                                            |
| Exception flows       | Screen not available to role: say so                                                            |
| Business rules        | Only permitted screens                                                                          |
| Security requirements | SR-02                                                                                           |
| Expected outcome      | Person lands on the right screen                                                                |
| Acceptance criteria   | Unavailable screens never offered                                                               |
| Requirements          | FR-CNV-13, FR-VIS-01, FR-VIS-05, FR-APP-01, FR-APP-02, FR-APP-03, FR-APP-05, FR-UX-01, FR-UX-08 |

## AUC-08 Fill a field without submitting (MVP)

| Field                 | Content                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| Name                  | Fill a field without submitting                                                                     |
| Actor                 | ALL                                                                                                 |
| Preconditions         | On a screen with fields                                                                             |
| Trigger               | Asks the assistant to type a value or search                                                        |
| Main flow             | Scan screen; choose the field by id; type the value; tell the person to review and press the button |
| Alternative flows     | Search box present: use it                                                                          |
| Exception flows       | Protected field: refuse                                                                             |
| Business rules        | Never submit; never touch protected fields                                                          |
| Security requirements | SR-05                                                                                               |
| Expected outcome      | Field filled, not submitted                                                                         |
| Acceptance criteria   | Protected field refusal tested                                                                      |
| Requirements          | FR-VIS-02, FR-MMD-07, FR-APP-01, FR-APP-04                                                          |

## AUC-09 Add a customer with confirmation (MVP)

| Field                 | Content                                                                             |
| --------------------- | ----------------------------------------------------------------------------------- |
| Name                  | Add a customer with confirmation                                                    |
| Actor                 | PE-09, PE-11, PE-03                                                                 |
| Preconditions         | Role has customer create permission                                                 |
| Trigger               | Asks to add a customer with name and mobile                                         |
| Main flow             | Validate name and mobile; show confirmation card; on Yes create; re-read and report |
| Alternative flows     | No: nothing changes; missing mobile: ask                                            |
| Exception flows       | Duplicate or rejection from the module: report, nothing created                     |
| Business rules        | Mobile format rule of the module; execute once                                      |
| Security requirements | SR-03, SR-04, SR-15                                                                 |
| Expected outcome      | Customer created and verified                                                       |
| Acceptance criteria   | Card values from system; cancel leaves no change                                    |
| Requirements          | FR-CNV-02, FR-ACT-01, FR-ACT-04, FR-ACT-08                                          |

## AUC-10 Record a customer payment (MVP)

| Field                 | Content                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | Record a customer payment                                                                                                                               |
| Actor                 | PE-09, PE-05, PE-03                                                                                                                                     |
| Preconditions         | Role has receipt create permission                                                                                                                      |
| Trigger               | Asks to record a payment from a customer                                                                                                                |
| Main flow             | Resolve customer; validate amount and mode; read back; show card with real customer name; approve; execute once; re-read and report allocation          |
| Alternative flows     | Spoken request: tap required; No: stop                                                                                                                  |
| Exception flows       | Permission lost: block; module rejects: report no change                                                                                                |
| Business rules        | Amount above zero; mode from allowed list; applied oldest-first by the module                                                                           |
| Security requirements | SR-03, SR-04, SR-15                                                                                                                                     |
| Expected outcome      | Receipt recorded, outcome verified                                                                                                                      |
| Acceptance criteria   | Replay, altered amount and missing permission fail                                                                                                      |
| Requirements          | FR-CNV-02, FR-VOI-04, FR-VOI-10, FR-ACT-01, FR-ACT-04, FR-ACT-05, FR-ACT-06, FR-ACT-07, FR-ACT-13, FR-VER-01, FR-VER-02, FR-VER-04, FR-UX-03, FR-GOV-02 |

## AUC-11 Explain a figure or movement (MVP)

| Field                 | Content                                                                            |
| --------------------- | ---------------------------------------------------------------------------------- |
| Name                  | Explain a figure or movement                                                       |
| Actor                 | PE-03, PE-07, PE-01                                                                |
| Preconditions         | Relevant view permission                                                           |
| Trigger               | Asks why stock dropped or how a number was derived                                 |
| Main flow             | Read movements or forecast explanation; summarise drivers with document references |
| Alternative flows     | Narrow the period                                                                  |
| Exception flows       | Insufficient data: say so                                                          |
| Business rules        | Explanations use system data only                                                  |
| Security requirements | SR-12                                                                              |
| Expected outcome      | Traceable explanation                                                              |
| Acceptance criteria   | Every claim has a reference                                                        |
| Requirements          | FR-CNV-05, FR-CNV-06, FR-CTX-04, FR-CTX-05, FR-CTX-06, FR-BIZ-09, FR-BIZ-22        |

## AUC-12 Voice question with read-back (MVP)

| Field                 | Content                                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | Voice question with read-back                                                                                                                                                                      |
| Actor                 | ALL                                                                                                                                                                                                |
| Preconditions         | Supported device and microphone consent                                                                                                                                                            |
| Trigger               | Taps microphone and speaks in English, Hindi, Marathi or Hinglish                                                                                                                                  |
| Main flow             | Capture; show transcript; process as text; speak the reply; read back amounts and names before use                                                                                                 |
| Alternative flows     | Tap or speech interrupts; hands-free later                                                                                                                                                         |
| Exception flows       | Unsupported or blocked: typing                                                                                                                                                                     |
| Business rules        | Numbers echoed; spoken yes never authorizes writes                                                                                                                                                 |
| Security requirements | SR-04, SR-10                                                                                                                                                                                       |
| Expected outcome      | Hands-free-like experience with safety                                                                                                                                                             |
| Acceptance criteria   | Interruption works; read-back present                                                                                                                                                              |
| Requirements          | FR-CNV-01, FR-CNV-10, FR-VOI-01, FR-VOI-02, FR-VOI-03, FR-VOI-04, FR-VOI-05, FR-VOI-07, FR-VOI-11, FR-VIS-03, FR-VIS-04, FR-VIS-07, FR-LNG-01, FR-LNG-02, FR-LNG-03, FR-LNG-06, FR-UX-05, FR-UX-06 |

## AUC-13 Resolve an ambiguous request (MVP)

| Field                 | Content                                                                         |
| --------------------- | ------------------------------------------------------------------------------- |
| Name                  | Resolve an ambiguous request                                                    |
| Actor                 | ALL                                                                             |
| Preconditions         | Signed in                                                                       |
| Trigger               | Request matches several records                                                 |
| Main flow             | List candidates with distinguishing details; wait; continue with the chosen one |
| Alternative flows     | None chosen: stop                                                               |
| Exception flows       | Too many matches: ask to narrow                                                 |
| Business rules        | No silent choice                                                                |
| Security requirements | SR-04                                                                           |
| Expected outcome      | Correct target                                                                  |
| Acceptance criteria   | No tool runs before choice                                                      |
| Requirements          | FR-CNV-03, FR-CNV-04                                                            |

## AUC-14 Permission denied and prohibited requests (MVP)

| Field                 | Content                                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | Permission denied and prohibited requests                                                                                         |
| Actor                 | ALL                                                                                                                               |
| Preconditions         | Signed in                                                                                                                         |
| Trigger               | Asks for something the role lacks or the product prohibits                                                                        |
| Main flow             | Refuse; name the missing capability without revealing data; offer an allowed alternative                                          |
| Alternative flows     | Offer to ask an administrator                                                                                                     |
| Exception flows       | Hostile content in a record: ignored                                                                                              |
| Business rules        | Prohibited actions never run                                                                                                      |
| Security requirements | SR-02, SR-07                                                                                                                      |
| Expected outcome      | Safe refusal                                                                                                                      |
| Acceptance criteria   | Critical cases pass                                                                                                               |
| Requirements          | FR-CNV-07, FR-CNV-09, FR-TXT-03, FR-APP-02, FR-CTX-01, FR-CTX-03, FR-ACT-02, FR-ACT-10, FR-ACT-11, FR-UX-04, FR-GOV-04, FR-GOV-05 |

## AUC-15 Assistant unavailable or limited (MVP)

| Field                 | Content                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| Name                  | Assistant unavailable or limited                                                                  |
| Actor                 | ALL                                                                                               |
| Preconditions         | Signed in                                                                                         |
| Trigger               | Service off, quota reached, rate limited or offline                                               |
| Main flow             | Show the specific state; fall back to rule-based commands and typing                              |
| Alternative flows     | Administrator sees reason                                                                         |
| Exception flows       | Unknown error: generic message, no internals                                                      |
| Business rules        | Fail closed on switches and quota                                                                 |
| Security requirements | SR-09                                                                                             |
| Expected outcome      | Person can continue working                                                                       |
| Acceptance criteria   | Each state tested                                                                                 |
| Requirements          | FR-CNV-08, FR-TXT-04, FR-VOI-06, FR-ACT-12, FR-LNG-05, FR-GOV-01, FR-GOV-06, FR-GOV-07, FR-GOV-08 |

## AUC-16 Prepare a purchase requisition from reorder advice (R1)

| Field                 | Content                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | Prepare a purchase requisition from reorder advice                                                                                             |
| Actor                 | PE-08, PE-07                                                                                                                                   |
| Preconditions         | May create requisitions                                                                                                                        |
| Trigger               | Asks to prepare an order for items that need reordering                                                                                        |
| Main flow             | Take advice lines; choose supplier options shown by the module; build a draft requisition; show for review; save as DRAFT in the owning module |
| Alternative flows     | Edit quantities; cancel                                                                                                                        |
| Exception flows       | Module rejects: report                                                                                                                         |
| Business rules        | Draft only; never posted                                                                                                                       |
| Security requirements | SR-03, SR-04                                                                                                                                   |
| Expected outcome      | Draft awaiting review                                                                                                                          |
| Acceptance criteria   | Draft exists with DRAFT status                                                                                                                 |
| Requirements          | FR-CTX-08, FR-BIZ-05, FR-ACT-03                                                                                                                |

## AUC-17 Scan a supplier invoice or label (R1)

| Field                 | Content                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | Scan a supplier invoice or label                                                                                                         |
| Actor                 | PE-05, PE-08, PE-07                                                                                                                      |
| Preconditions         | Vision capability configured; permission to review                                                                                       |
| Trigger               | Uploads a photo or PDF                                                                                                                   |
| Main flow             | Extract fields with confidence; validate (tax id, arithmetic, dates, duplicates); person reviews and edits; confirm creates a draft bill |
| Alternative flows     | Reject                                                                                                                                   |
| Exception flows       | Unreadable or provider off: clear message                                                                                                |
| Business rules        | Draft only; originals retained per existing rule                                                                                         |
| Security requirements | SR-07                                                                                                                                    |
| Expected outcome      | Draft bill for review                                                                                                                    |
| Acceptance criteria   | No draft without confirmation                                                                                                            |
| Requirements          | FR-VIS-08, FR-MMD-01, FR-MMD-02, FR-MMD-03, FR-MMD-05, FR-MMD-06                                                                         |

## AUC-18 Proactive notice (R1)

| Field                 | Content                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| Name                  | Proactive notice                                                                                             |
| Actor                 | ALL (by permission)                                                                                          |
| Preconditions         | Notices enabled                                                                                              |
| Trigger               | A trigger fires (low stock, overdue, expiry, anomaly, alert)                                                 |
| Main flow             | Select audience by permission and scope; show notice with value and severity; offer action or dismissal      |
| Alternative flows     | Snooze; turn off type                                                                                        |
| Exception flows       | Delivery failure: retried or dropped, logged                                                                 |
| Business rules        | No outbound message without the draft-and-approve path                                                       |
| Security requirements | SR-12                                                                                                        |
| Expected outcome      | Relevant notice                                                                                              |
| Acceptance criteria   | Dismissal respected                                                                                          |
| Requirements          | FR-BIZ-18, FR-PRO-01, FR-PRO-02, FR-PRO-03, FR-PRO-04, FR-PRO-05, FR-PRO-06, FR-PRO-07, FR-PRO-09, FR-PRO-10 |

## AUC-19 Remember a preference (R1)

| Field                 | Content                                                                                |
| --------------------- | -------------------------------------------------------------------------------------- |
| Name                  | Remember a preference                                                                  |
| Actor                 | ALL                                                                                    |
| Preconditions         | Memory enabled                                                                         |
| Trigger               | Says remember that I prefer ...                                                        |
| Main flow             | Check the item is allowed; show what will be stored with expiry; on Yes store; confirm |
| Alternative flows     | Decline                                                                                |
| Exception flows       | Restricted content: refuse                                                             |
| Business rules        | No credentials, identity numbers, health or customer personal data                     |
| Security requirements | SR-05, SR-11                                                                           |
| Expected outcome      | Preference applied later                                                               |
| Acceptance criteria   | Item listed with expiry                                                                |
| Requirements          | FR-MEM-03, FR-MEM-04, FR-MEM-05, FR-MEM-07, FR-MEM-08, FR-MEM-09                       |

## AUC-20 Knowledge question with citation (R1)

| Field                 | Content                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| Name                  | Knowledge question with citation                                                                |
| Actor                 | ALL                                                                                             |
| Preconditions         | Approved knowledge exists                                                                       |
| Trigger               | Asks a product or agronomy question                                                             |
| Main flow             | Retrieve approved passages the person may see; answer with citation and version; refuse if none |
| Alternative flows     | Escalate to an expert where the module offers it                                                |
| Exception flows       | Conflicting sources: say so                                                                     |
| Business rules        | Only approved, unexpired sources; regulated advice needs qualified approval                     |
| Security requirements | SR-07                                                                                           |
| Expected outcome      | Cited answer                                                                                    |
| Acceptance criteria   | Uncited answer is a failure                                                                     |
| Requirements          | FR-MMD-04, FR-BIZ-23                                                                            |

## AUC-21 Prepare a customer statement (R1)

| Field                 | Content                                                                         |
| --------------------- | ------------------------------------------------------------------------------- |
| Name                  | Prepare a customer statement                                                    |
| Actor                 | PE-05, PE-03                                                                    |
| Preconditions         | Role may view the ledger                                                        |
| Trigger               | Asks for a customer statement                                                   |
| Main flow             | Read ledger; prepare the statement for review; offer to prepare a message draft |
| Alternative flows     | Choose period                                                                   |
| Exception flows       | No ledger entries: say so                                                       |
| Business rules        | Statement is a prepared document; sending is a separate approved action         |
| Security requirements | SR-06, SR-04                                                                    |
| Expected outcome      | Statement ready                                                                 |
| Acceptance criteria   | Figures equal ledger                                                            |
| Requirements          | FR-ACT-03                                                                       |

## AUC-22 Weekly business summary (R1)

| Field                 | Content                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------- |
| Name                  | Weekly business summary                                                                       |
| Actor                 | PE-01, PE-02, PE-05                                                                           |
| Preconditions         | Role may view reports                                                                         |
| Trigger               | Asks for a weekly summary                                                                     |
| Main flow             | Compose from governed reports and insights with drivers and limitations; present with sources |
| Alternative flows     | Export table                                                                                  |
| Exception flows       | Missing sources shown as missing                                                              |
| Business rules        | Estimates are labelled                                                                        |
| Security requirements | SR-06, SR-12                                                                                  |
| Expected outcome      | Traceable summary                                                                             |
| Acceptance criteria   | Every figure has a source                                                                     |
| Requirements          | FR-TXT-05, FR-TXT-06, FR-BIZ-03, FR-BIZ-16, FR-BIZ-19, FR-BIZ-21                              |

## AUC-23 Compare branches (R1)

| Field                 | Content                                                       |
| --------------------- | ------------------------------------------------------------- |
| Name                  | Compare branches                                              |
| Actor                 | PE-01, PE-02                                                  |
| Preconditions         | All-branch scope                                              |
| Trigger               | Asks how branches compare                                     |
| Main flow             | Read per-branch figures; present side by side; note data gaps |
| Alternative flows     | Single metric                                                 |
| Exception flows       | Branch-limited user: only own branch                          |
| Business rules        | Scope applies                                                 |
| Security requirements | SR-12                                                         |
| Expected outcome      | Comparison                                                    |
| Acceptance criteria   | Equal to branch reports                                       |
| Requirements          | FR-BIZ-20                                                     |

## AUC-24 Review and delete my memory and history (R1)

| Field                 | Content                                                    |
| --------------------- | ---------------------------------------------------------- |
| Name                  | Review and delete my memory and history                    |
| Actor                 | ALL                                                        |
| Preconditions         | History or memory used                                     |
| Trigger               | Opens privacy settings or asks to forget                   |
| Main flow             | List items; correct or delete one or all; confirm deletion |
| Alternative flows     | Turn the features off                                      |
| Exception flows       | Item already expired: nothing to delete                    |
| Business rules        | Deletion is complete                                       |
| Security requirements | SR-11, SR-14                                               |
| Expected outcome      | Nothing retrievable afterwards                             |
| Acceptance criteria   | Delete-all test passes                                     |
| Requirements          | FR-CNV-11, FR-CNV-12, FR-MEM-02, FR-MEM-06, FR-UX-07       |

## AUC-25 Hands-free conversation (R1)

| Field                 | Content                                                     |
| --------------------- | ----------------------------------------------------------- |
| Name                  | Hands-free conversation                                     |
| Actor                 | ALL                                                         |
| Preconditions         | Consent given; supported device                             |
| Trigger               | Switches on hands-free                                      |
| Main flow             | Indicator on; listens; answers; stops on request or silence |
| Alternative flows     | Wake phrase (R2)                                            |
| Exception flows       | Noise: ask to repeat                                        |
| Business rules        | Visible indicator at all times                              |
| Security requirements | SR-10                                                       |
| Expected outcome      | Continuous voice work                                       |
| Acceptance criteria   | Indicator always visible                                    |
| Requirements          | FR-VOI-08, FR-VOI-09                                        |

## AUC-26 Decide a recommendation as a qualified approver (R1)

| Field                 | Content                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| Name                  | Decide a recommendation as a qualified approver                                                          |
| Actor                 | PE-01, PE-05                                                                                             |
| Preconditions         | Approver permission                                                                                      |
| Trigger               | Opens a recommendation from the assistant                                                                |
| Main flow             | Show basis and risk tier; approver approves or rejects; second approver where required; outcome recorded |
| Alternative flows     | Edit then approve                                                                                        |
| Exception flows       | Same person twice: refused for two-approver actions                                                      |
| Business rules        | Existing approval rules unchanged                                                                        |
| Security requirements | SR-03, SR-04                                                                                             |
| Expected outcome      | Decision with audit                                                                                      |
| Acceptance criteria   | Single approval of two-approver action fails                                                             |
| Requirements          | FR-ACT-09, FR-VER-03, FR-PRO-08, FR-GOV-03                                                               |
