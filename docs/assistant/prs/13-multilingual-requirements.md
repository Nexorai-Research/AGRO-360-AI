# 13 Multilingual Requirements

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

| Topic                         | Requirement                                                                            | State                                          |
| ----------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Supported assistant languages | English, Hindi, Marathi, Hinglish (Latin or Devanagari script)                         | Evaluated in the existing golden set [V]       |
| UI languages                  | 23 exist for screens; assistant quality is promised only for the four above            | [V] UI; [U] assistant quality beyond four      |
| Language detection            | Detect per message; mixed sentences allowed                                            | Partly [V] (prompt receives `lang`)            |
| Switching                     | By saying so or by setting; applies from the next reply                                | [V] tool `set_language` for screens            |
| Mixed-language conversations  | Number words, units and product names in either language (for example ek bag urea)     | [V] voice parser covers number words and units |
| Regional terminology          | Terms such as udhaar, bori, quintal and franchise aliases resolve to catalogue entries | [V] aliases (about 125 seeded)                 |
| Speech languages              | English, Hindi, Marathi for recognition and speech                                     | [V]                                            |
| Unsupported languages         | Say so, answer in English, offer the supported list                                    | [P]                                            |
| Formatting                    | Indian digit grouping, rupee symbol read as rupees, dates in the person's convention   | Partly [V]                                     |
| Script handling               | Devanagari and Latin both accepted for products and names                              | [V] search folds both                          |
| Safety                        | Refusals and confirmations must be equally clear in every supported language           | [P] evaluated                                  |

| ID        | The assistant shall                                                                                            | Release | State             | Personas | Modules | Security | Use cases | Test  | Acceptance                                    |
| --------- | -------------------------------------------------------------------------------------------------------------- | ------- | ----------------- | -------- | ------- | -------- | --------- | ----- | --------------------------------------------- |
| FR-LNG-01 | Detect the language of each message among English, Hindi, Marathi and Hinglish                                 | MVP     | Partly exists [V] | ALL      | M15     | SR-06    | AUC-12    | EV    | Detection cases pass in evals                 |
| FR-LNG-02 | Allow the person to switch language by saying so or by setting                                                 | MVP     | Exists [V]        | ALL      | M15     | SR-06    | AUC-12    | EV,UT | Switch applies to the next reply              |
| FR-LNG-03 | Handle mixed-language sentences and number words (for example ek bag urea) and unit words                      | MVP     | Exists [V]        | ALL      | M15     | SR-06    | AUC-12    | UT,EV | Voice parsing cases pass                      |
| FR-LNG-04 | Understand regional business terms (for example udhaar, bori, quintal) and the franchise's own product aliases | MVP     | Partly exists [V] | ALL      | M04,M15 | SR-06    | AUC-03    | UT,EV | Term and alias cases pass                     |
| FR-LNG-05 | State clearly when a language is not supported with the assistant and reply in English with an offer           | MVP     | New [P]           | ALL      | M15     | SR-06    | AUC-15    | EV    | Unsupported language cases reply as specified |
| FR-LNG-06 | Write numbers, dates and currency in the person's locale, with amounts read aloud correctly                    | MVP     | Partly exists [V] | ALL      | M15     | SR-06    | AUC-12    | UT    | Spoken rupee amounts correct in tests         |
