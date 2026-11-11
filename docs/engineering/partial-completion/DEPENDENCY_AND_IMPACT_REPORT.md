# Dependency and change impact report

## Shared components touched in this execution

| Change                                                                                                    | Consumers                                                              | Risk                                                                                                                   | Regression coverage                  |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `renderInvoiceHtml` follows the print template (paper, batch, expiry, HSN, terms, footer)                 | `GET /sales/invoices/:id/print`, the invoice share link, the M07 tests | Output changes only where a franchise changed its template. When the caller names no paper, the template paper is used | `m07-sales` (16 of 16), `sales-api`  |
| `dayEndSummary` keys unified to camelCase; `listDayEnds` returns camelCase and reads old stored summaries | the day-end screen, `POST /pos/day-end` (stores the summary)           | A client that read the snake_case keys. None exists in the repository                                                  | `sales-api`, `m07-sales`, `m07-rest` |
| `dayEndSummary` checks the branch scope and that the branch exists                                        | `GET /pos/day-end`                                                     | A branch-restricted user can no longer preview another branch; another franchise gets 404                              | `sales-api`                          |
| `formDialog` accepts a DOM node as `intro`                                                                | every dialog                                                           | None for string intros                                                                                                 | web syntax test, browser run         |

## Not to be changed without an owner decision

Anything that depends on the open decisions in `docs/PROGRESS.md` ("Architecture decisions awaiting owner approval") and in the conformance register.

## Priority model applied

P0 security and data integrity (the unscoped day-end preview was fixed under this), P1 core workflows (print, day-end), P2 supporting work (tests that close a stated gap), P3 the rest. Use cases with an external blocker are not scheduled.
