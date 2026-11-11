# Implementation execution plan

A use case is picked only when (1) its specification is in the tracker, (2) no external dependency or open owner decision blocks it, and (3) the missing part can be tested with the repository's own test setup.

## Batch 1 (done in this execution)

| UC     | Gap                                                                                       | Change                                                                      |
| ------ | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| UC-120 | The HTML invoice ignored the print template                                               | Template drives paper, batch, expiry, HSN, terms and footer                 |
| UC-132 | Day-end screen showed no figures and no closed days; summary keys mixed; preview unscoped | Two-step screen, closed-days list, one key style, scope and existence check |
| UC-053 | Tracker said sales tax is 0 although the tax engine is wired                              | Evidence checked against tests, status moved to DONE                        |
| UC-205 | Journal posting at the API layer had no test                                              | Posting and reversal tested through the same ports                          |
| UC-076 | HTTP route of the one-click requisition had no test                                       | Route test added (not yet run)                                              |

## Next, in order

1. UC-061 XLSX import: done (batch 1b, see IMPLEMENTATION_PROGRESS_REPORT.md).
2. UC-062 background export above 10,000 rows: needs somewhere to keep the finished file (file storage is not available) and a job table; same blocker as UC-235. Not started.
3. UC-129: call the M11 rule evaluator (UC-330) from the sale path, after the owner confirms which rules gate a sale.
4. UC-178: move the sales and COGS postings onto the posting-rule table (CR-59).
5. Everything else in the gap register that names no external blocker, one at a time, specification first.

Not scheduled: use cases whose class is storage, M14, M15, GSP, Keycloak authenticator or an open decision. They need the dependency or the decision first.
