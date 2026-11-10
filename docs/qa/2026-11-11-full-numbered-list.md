# QA list of 2026-11-11 (AGRO360_FULL_NUMBERED_LIST, 358 items) - what was done

Source: the QA report "Complete Numbered Issue List" (16 backend items, 35 UI and logic items, 306 required-field instances of two root causes). Each item below says what changed, where it is tested, or why it is not a code change.

Checked three ways: (1) the automated suites (unit, every API test file, every integration file); (2) the application run in a real browser against a throw-away franchise (sign-in, every Reports tab, a dialog's required-field star and border, table CSV, money format); (3) this list against the diff, item by item.

## Part A - backend and API

| #   | Status        | What                                                                                                                                                                                                                                                                                                 |
| --- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Fixed (setup) | `scripts/env/keycloak-bootstrap.ts`: with `APP_ENV=production` the web client has Direct Access Grants OFF. Development keeps it for the test scripts. The live realm must be re-bootstrapped (or the switch turned off in the Keycloak console) - a code change cannot reach a running Keycloak.    |
| 2   | Fixed (setup) | In production mode the bootstrap does not create the development users and their published password. The owner on the live server must have the password rotated by an administrator.                                                                                                                |
| 3   | Fixed         | The franchise's `mfaRequiredRoles` policy is enforced: with `ENFORCE_MFA=true` a token with `acr` below 2 (and no `otp` in `amr`) is refused with `MFA_REQUIRED` (403) for the roles the policy lists. Test: `hardening-api.test.ts` (#3). Keycloak must issue `acr` 2 after the authenticator step. |
| 4   | Fixed         | `dec()` no longer throws a plain error for text that is not a number; every money or quantity field now answers 400. The missing-state check (`BRANCH_STATE_MISSING`, 422) was already in the sales path. Test: `hardening-api.test.ts` (#4).                                                        |
| 5   | Fixed         | The OpenAPI document and Swagger UI are served only with `API_DOCS=true`. Test: `hardening-api.test.ts` (#5).                                                                                                                                                                                        |
| 6   | Fixed         | Two buckets: per address (a request with a token gets ten times the anonymous limit) and, after the token is verified, per signed-in user. Test: `hardening-api.test.ts` (#6).                                                                                                                       |
| 7   | Fixed         | A database complaint about an id that is not a UUID becomes 404 (other malformed values 400) for every route, in `mapDbError` and in the global error filter. Test: `hardening-api.test.ts` (#7).                                                                                                    |
| 8   | Fixed         | `/prices/resolve` validates `skuId` (required, an id), `date` and the customer ids. Test: `hardening-api.test.ts` (#8).                                                                                                                                                                              |
| 9   | Fixed         | The Home screen shows a "Finish setting up before you start billing" notice while neither the company profile nor any branch has a GST state.                                                                                                                                                        |
| 10  | Fixed         | `limit` on every list endpoint must be a whole number from 1 to 5000 (400 otherwise); one place, `singleValued`. Test: `hardening-api.test.ts` (#10). The cap is 5000, not 200, because existing screens ask for up to 1000.                                                                         |
| 11  | Fixed         | `sales.price.override` removed from the Cashier role (role seed, permission fallback map, and migration `0033` for franchises that already exist). Test: `hardening-api.test.ts` (#11), `identity.test.ts`.                                                                                          |
| 12  | Fixed         | HSTS and Permissions-Policy (plus nosniff and referrer policy) are sent by the API and by `infra/aws/Caddyfile`. Test: `hardening-api.test.ts` (#5).                                                                                                                                                 |
| 13  | Fixed         | `x-powered-by` is disabled. Test: `hardening-api.test.ts` (#5).                                                                                                                                                                                                                                      |
| 14  | Fixed         | The route is `POST /crm/bookings/reminders/sent` (was `reminders:sent`). Test: `crm-api.test.ts`.                                                                                                                                                                                                    |
| 15  | Fixed (setup) | The bootstrap lists the localhost redirect URIs only outside production mode. The live client must be re-bootstrapped.                                                                                                                                                                               |
| 16  | Data          | QA fixtures in a demo franchise are data, not code. Move them to a separate tenant or purge them.                                                                                                                                                                                                    |

## Part B - UI and logic

| #   | Status        | What                                                                                                                                                                                 |
| --- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 17  | Fixed         | "Download CSV" exports the rows the search matches (all pages), not the rows the search filtered out. Browser-checked: search "seed" over 40 rows exported 4 rows.                   |
| 18  | Fixed         | `mobile` and `village` blanked in the customer edit form are sent as null.                                                                                                           |
| 19  | Fixed         | Loyalty points accept negative numbers (explicit `min`).                                                                                                                             |
| 20  | Fixed         | Resuming a held bill restores the customer and the bill discount.                                                                                                                    |
| 21  | Not a defect  | `applyFieldRules` is called: `main.js` runs it on the whole page and again on every change (MutationObserver), so hand-built line inputs are covered.                                |
| 22  | Fixed         | Every quantity, cost and reorder field in Inventory is `type: 'number'` (13 fields).                                                                                                 |
| 23  | Fixed         | Accounts with no group get an "Ungrouped accounts" section in the chart.                                                                                                             |
| 24  | Fixed         | The employee form shows bank fields only with `hr.salary.view`, and the API refuses bank and ID changes without it (403). The server check is new.                                   |
| 25  | Fixed         | Reorder quantities add up the signed net over all bills and clamp once at the end.                                                                                                   |
| 26  | Fixed         | One `money()` in `ui.js` (dash for no figure); every screen uses it, products included. Inventory keeps its own "hidden" wording because there it means "you may not see the value". |
| 27  | Fixed         | Loyalty-tier spend and discount are number fields, cast with `Number()`.                                                                                                             |
| 28  | Fixed         | Greeting month 1-12, day 1-31.                                                                                                                                                       |
| 29  | Fixed         | The territory officer picker fails closed: nobody is offered, with an error line, when the role cannot be loaded.                                                                    |
| 30  | Fixed         | A new MRP item must have an MRP.                                                                                                                                                     |
| 31  | Fixed         | MRP, selling price and cost are number fields (also the pack size, reorder level and shelf life).                                                                                    |
| 32  | Fixed         | Supplier credit limit is cast with `Number()` like credit days.                                                                                                                      |
| 33  | Fixed         | POS quantity, price and discount inputs have `min` / `max` (0 to 100 for discounts).                                                                                                 |
| 34  | Fixed         | The live preview ignores any answer that is not the newest.                                                                                                                          |
| 35  | Fixed         | Holding a bill clears the bill discount.                                                                                                                                             |
| 36  | Fixed         | The write-off recovery amount has a maximum equal to what is still unrecovered, shown as a hint.                                                                                     |
| 37  | Fixed         | Reorder rule: minimum <= reorder level <= maximum is checked before saving.                                                                                                          |
| 38  | Fixed         | The voucher list shows the error and keeps the filters when the request fails.                                                                                                       |
| 39  | Fixed         | The opening-balance plug account is flagged by the server (`isOpeningPlug`), not by the code string in the screen.                                                                   |
| 40  | Fixed         | "Repay early" only for advances that were paid out (OPEN, RECOVERING).                                                                                                               |
| 41  | Fixed         | HSN digits is a select with 4, 6 and 8.                                                                                                                                              |
| 42  | Fixed         | Document alert lead times are validated as whole numbers before saving.                                                                                                              |
| 43  | Fixed         | Permission boxes for permissions the signed-in user does not hold are locked, with an explanation on hover.                                                                          |
| 44  | Fixed         | A failed audit search shows a toast and keeps the filters and table.                                                                                                                 |
| 45  | Fixed         | Audit and platform-audit searches filter as you type (`liveSearch`).                                                                                                                 |
| 46  | Fixed         | An out-of-range daily goal gives a message and keeps the earlier goal.                                                                                                               |
| 47  | Fixed         | Supplier-bill receipts load in parallel.                                                                                                                                             |
| 48  | Fixed         | The advance instalment amount is formatted like the other columns.                                                                                                                   |
| 49  | Fixed         | Latitude 0 counts as shared (`!= null`).                                                                                                                                             |
| 50  | Not a defect  | The raw inputs get the name-based rules from `applyFieldRules` (same as #21). Where a field is a true form field the dialogs already use `formDialog`.                               |
| 51  | Fixed         | Error toasts carry a Dismiss button and stay up to a minute instead of eight seconds.                                                                                                |
| 52  | Left as it is | Unknown server field names are shown in readable form; keeping each screen's field names equal to the API's is an ongoing convention, not a single change.                           |

## Part C - required-field marks (items 53-358)

Both root causes fixed once, as the report asked:

1. The star in a required field's label is its own `<span class="req-mark">` and is red (`ui.js`, `styles.css`). Browser-checked: the computed colour is `rgb(180, 35, 42)`.
2. The red border no longer shows when a dialog opens. The rule that matched every empty required input (`input:invalid:not(:placeholder-shown)`) is gone; only `aria-invalid="true"`, set after a failed Save, turns a field red. Browser-checked: required and optional inputs have the same border on opening.

All 306 listed fields are built by `formDialog`, so they are covered by these two changes.
