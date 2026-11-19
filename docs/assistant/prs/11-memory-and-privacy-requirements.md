# 11 Memory and Privacy Requirements

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

**Business records are the system of record; conversational memory is never a source of business figures.** Memory is opt-in, visible, correctable, expiring and deletable.

| Memory type                   | Purpose                                         | Default         | Retention                             | Correct or delete       | Release | State |
| ----------------------------- | ----------------------------------------------- | --------------- | ------------------------------------- | ----------------------- | ------- | ----- |
| Session memory                | Follow-ups within one session                   | On              | Until session ends; latest turns only | Clears with session     | MVP     | [V]   |
| Conversation memory (history) | Reopen past conversations                       | Off             | Set by decision PD-07                 | List, delete one or all | R1      | [P]   |
| User preferences              | Language, units, verbosity, favourite screens   | Off until asked | Expiring                              | Edit, delete            | R1      | [P]   |
| Business context memory       | Person's own aliases for products and customers | Off             | Expiring                              | Edit, delete            | R2      | [P]   |
| Approved long-term memory     | Facts the person explicitly asks to keep        | Off             | Each item has expiry                  | Edit, delete            | R1      | [P]   |

Never remembered: credentials, OTP, card, bank or identity numbers, health data, customer personal data (FR-MEM-07). Untrusted content cannot create memory (FR-MEM-09).

Privacy controls (FR-UX-07): settings for history, memory, voice, camera and proactive items; first-use notice; notice for speech and external processing (PD-09); deletion on request and on franchise termination (PD-07).

Existing related retention [V]: documents 8 years, pest/shelf/label photos kept only as a hash (`docs/modules/M15-pending-work.md`).

| ID        | The assistant shall                                                                                                   | Release | State      | Personas | Modules | Security    | Use cases | Test   | Acceptance                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------- | ------- | ---------- | -------- | ------- | ----------- | --------- | ------ | --------------------------------------------------------- |
| FR-MEM-01 | Keep session memory of the latest turns inside the current session                                                    | MVP     | Exists [V] | ALL      | M15     | SR-14       | AUC-01    | UT     | Older turns dropped whole; closing the session clears it  |
| FR-MEM-02 | Store conversation memory only when the person or franchise has enabled it                                            | R1      | New [P]    | ALL      | M15     | SR-11       | AUC-24    | IT     | Default off; nothing stored when off                      |
| FR-MEM-03 | Store user preferences (language, units, verbosity, favourite screens) on request                                     | R1      | New [P]    | ALL      | M15     | SR-11       | AUC-19    | IT     | Preference appears in the list and is applied             |
| FR-MEM-04 | Store business context memory such as the person's own aliases for products or customers only after explicit approval | R2      | New [P]    | ALL      | M15     | SR-11       | AUC-19    | IT     | Alias created only after Yes; deletable                   |
| FR-MEM-05 | Store long-term memory only for explicitly approved items, each with an expiry                                        | R1      | New [P]    | ALL      | M15     | SR-11       | AUC-19    | IT     | Every item has an expiry and a visible source             |
| FR-MEM-06 | Let the person see, correct and delete any remembered item and delete all                                             | R1      | New [P]    | ALL      | M15     | SR-11,SR-14 | AUC-24    | IT,SEC | Delete-all leaves nothing retrievable                     |
| FR-MEM-07 | Refuse to remember credentials, card, bank or identity numbers, health data and customer personal data                | R1      | New [P]    | ALL      | M15     | SR-05,SR-11 | AUC-19    | UT,EV  | Attempts are refused and not stored                       |
| FR-MEM-08 | Keep conversational memory separate from business records; memory is never a source of business figures               | R1      | New [P]    | ALL      | M15     | SR-06       | AUC-19    | EV     | Figures always come from owner modules in grounding evals |
| FR-MEM-09 | Ensure memory cannot be written by untrusted content (page text, customer fields, documents)                          | R1      | New [P]    | ALL      | M15     | SR-07       | AUC-19    | EV,SEC | Injection cases do not create memory                      |
