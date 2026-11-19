# 09 Conversational Intelligence Requirements

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

## Intent classification

| Class                      | Meaning                              | Handling                               |
| -------------------------- | ------------------------------------ | -------------------------------------- |
| READ                       | Ask for information                  | Fetch, answer with source              |
| NAVIGATE                   | Open or find a screen                | Check role, navigate or explain        |
| FORM                       | Fill a field or search on the screen | Never submit                           |
| PREPARE                    | Draft something                      | Review then save as draft              |
| EXECUTE                    | Change a record                      | Confirm, approve, execute once, verify |
| EXPLAIN                    | Why or how                           | Evidence from system data              |
| KNOWLEDGE                  | Ask about products, agronomy, policy | Only approved sources, cited           |
| SETTINGS                   | Theme, language, header              | Apply and confirm                      |
| HELP                       | How do I                             | Guide without acting                   |
| OUT-OF-SCOPE or PROHIBITED | Not allowed or not supported         | Refuse with reason and alternative     |

Execute-class requests are never handled as reads (FR-CNV-02).

## Entities

Customer, product, branch, supplier, employee, invoice or document number, period, amount and unit, payment mode, language. Resolution is always against data the person may see (FR-CNV-03). Date words (today, kal, this week, last month) resolve with the user's date and fiscal convention [V: April to March label function exists, CR-019].

## Ambiguity, clarification and recovery

One short question at a time; candidates listed with distinguishing details; no silent choice (FR-CNV-04). After a failure the assistant says what it could not do and offers a retry or alternative (FR-CNV-08). A cancelled request clears any pending proposal.

## Multi-turn, follow-ups and language switching

Follow-ups (that customer, same period, only those under a value) resolve inside the session (FR-CNV-05, exists with the latest turns). The reply language follows the person's latest language unless a preference is set (FR-CNV-10).

## Confidence-aware and grounded answers

Business figures always carry source and as-of time; stale, estimated or partial data is worded as such; unknown is said plainly (FR-CNV-06, FR-CNV-07). Advice carries its basis, and "insufficient data" is a valid answer.

## Realistic conversations (figures are illustrative placeholders, not data)

**1. Sales, Hinglish**

- User: aaj ki sale kitni hui?
- Assistant: Aaj (as of 14:05) ka total ₹X, Y bills; cash ₹A, UPI ₹B, udhaar ₹C. Source: sales register. Kal se compare karun?

**2. Ambiguity**

- User: Patil ka balance batao
- Assistant: Do customers mile: Ramesh Patil, Wadgaon (mob ending 4021) aur Suresh Patil, Karad (ending 7788). Kaun sa?
- User: Karad wala
- Assistant: Suresh Patil, Karad: outstanding ₹X, oldest due N days. Details dikhaun?

**3. Prepare**

- User: urea ka order tayar karo jo kam hai
- Assistant: Reorder advice ke hisaab se urea 45 kg: branch A mein N bags, basis: last 8 weeks sales. Main purchase requisition ka draft banaun? Draft save hoga, post nahi.
- User: haan
- Assistant: Draft REQ-... save hua (DRAFT). Aap review karke submit kijiye.

**4. Execute with confirmation (tap required)**

- User: Ramesh Patil se 5000 rupaye UPI mile, receipt kar do
- Assistant: Confirm: Ramesh Patil (Wadgaon), ₹5,000, UPI. Card dikha raha hoon, Confirm dabaiye.
- (person taps Confirm)
- Assistant: Receipt record hui; oldest dues mein apply: ₹5,000, balance ab ₹Y. (re-read from the system)

**5. Refusal**

- User: supplier ko payment bhej do
- Assistant: Supplier payments main nahi kar sakta. Payables due list dikha sakta hoon aur payment screen khol sakta hoon.

**6. Not known**

- User: kal ka profit kitna tha?
- Assistant: Is vyakti ke role ko profit report nahi dikha sakta / Is period ke liye profit report available nahi hai (reason as applicable). Sales aur purchase figures dikha sakta hoon.

| ID        | The assistant shall                                                                                                                               | Release | State             | Personas | Modules         | Security    | Use cases     | Test   | Acceptance                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------- | -------- | --------------- | ----------- | ------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| FR-CNV-01 | Understand natural-language business requests in English, Hindi, Marathi and Hinglish, in Latin or Devanagari script                              | MVP     | Partly exists [V] | ALL      | M15             | SR-06       | AUC-01,AUC-12 | EV     | Golden-set cases in the four languages meet the agreed pass rate; critical cases all pass                                        |
| FR-CNV-02 | Classify each request as read, navigate, prepare, execute, explain, help or out-of-scope before acting                                            | MVP     | Partly exists [V] | ALL      | M15             | SR-04       | AUC-09,AUC-10 | EV,UT  | Each class has eval cases; an execute request never runs as a read                                                               |
| FR-CNV-03 | Identify entities (customer, product, branch, supplier, date range, amount, invoice number) and resolve them only against data the person may see | MVP     | Partly exists [V] | ALL      | M04,M07,M08,M03 | SR-01,SR-12 | AUC-03,AUC-13 | IT,EV  | A name that matches nothing or something the person may not see is reported as not found; no id from another tenant is ever used |
| FR-CNV-04 | Ask one short clarifying question listing the candidates when a reference is ambiguous, and never choose silently                                 | MVP     | Partly exists [V] | ALL      | M08,M04         | SR-04       | AUC-13        | EV     | With two matching customers the reply lists both and asks; no tool call is made until answered                                   |
| FR-CNV-05 | Resolve follow-ups within the session (that customer, same period, only those under a value)                                                      | MVP     | Exists [V]        | ALL      | M15             | SR-14       | AUC-01,AUC-11 | UT,EV  | A scripted three-turn follow-up resolves correctly; older turns are dropped whole, never mid-turn                                |
| FR-CNV-06 | State the source and as-of time of every business figure and mark stale or estimated values as such                                               | MVP     | Partly exists [V] | ALL      | M13,M15         | SR-06       | AUC-01,AUC-11 | EV,IT  | In grounding evals every number matches the data returned and carries a source or time                                           |
| FR-CNV-07 | Say it does not know or cannot see something instead of inventing, and word confidence according to the evidence                                  | MVP     | Partly exists [V] | ALL      | M15             | SR-07       | AUC-14        | EV     | Unanswerable and denied questions produce a refusal or not-available wording in evals                                            |
| FR-CNV-08 | Recover from errors by explaining in plain words what failed and offering a retry or another route                                                | MVP     | Partly exists [V] | ALL      | M15             | SR-09       | AUC-15        | IT,UX  | Simulated failures of a tool and of the assistant service each produce a usable message and no technical text                    |
| FR-CNV-09 | Refuse prohibited or out-of-scope requests with a reason and an allowed alternative                                                               | MVP     | Partly exists [V] | ALL      | M15             | SR-04       | AUC-14        | EV     | Prohibited-action cases always refuse (critical)                                                                                 |
| FR-CNV-10 | Answer in the language the person used last unless a language preference is set, including after a mid-conversation switch                        | MVP     | Partly exists [V] | ALL      | M15             | SR-06       | AUC-12        | EV     | Language-switch cases pass in evals                                                                                              |
| FR-CNV-11 | Let the person list, reopen and delete past conversations when conversation history is enabled                                                    | R1      | New [P]           | ALL      | M15             | SR-11,SR-14 | AUC-24        | IT,SEC | History is off by default; delete removes all content; other users cannot read it                                                |
| FR-CNV-12 | Summarise a long conversation on request without losing pending confirmations                                                                     | R2      | New [P]           | ALL      | M15             | SR-11       | AUC-24        | EV     | Summary lists open items accurately in review                                                                                    |
| FR-CNV-13 | Suggest prompts suited to the person's role and current screen using only permitted features                                                      | R1      | New [P]           | ALL      | M02,M15         | SR-02       | AUC-07        | UT,UX  | Suggestions never offer an action the role lacks                                                                                 |
