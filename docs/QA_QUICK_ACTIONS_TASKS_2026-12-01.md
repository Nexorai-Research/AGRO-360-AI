# QA tasks: Home quick actions and UI/UX

- **Status:** All High (T-01 to T-03) and Medium (T-04 to T-09, T-11, T-12) tasks are fixed in code and checked in the local browser; not committed or deployed. High and Medium are committed in `b98f187`; the Low tasks (T-10, T-13 to T-16) and the checks in T-17 in the commit after it. T-18 is open only for the mobile-size window. Nothing has been filed in any tracker.
- **Build:** local dev, branch `183-ui-ux-overview-and-fixes` @ `9b2a6d6`, Node 22.12 with `--experimental-strip-types` (the project asks for Node 24).
- **Login:** `a.owner`, local dev data. Window about 1536 x 640.

## How far the testing went

- **Round 1 (by hand):** New bill, Purchase order, Add product and Add customer each saved one test record. Stock and Collections were only viewed.
- **Rounds 2 and 3 (script):** screens were only opened, no forms. Round 3 hit the rate limit, and its Collections result was not read. The script's clicks opened full pages instead of drawers, so these rounds say nothing about drawer behaviour.
- **Dashboard tabs seen:** Home, Purchases, Products, Customers, Inventory, Collections. **The Sales dashboard tab was not checked** (see T-18).

## Task list

| Done | ID | Task | Priority |
|---|---|---|---|
| [x] | T-01 | Add customer: duplicate mobile error leaves the user stuck | High |
| [x] | T-02 | "too many requests" when moving between screens; Home makes too many calls | High |
| [x] | T-03 | Home figures stay old after saving a bill | High |
| [x] | T-04 | Home and Collections show different customer counts for dues | Medium |
| [x] | T-05 | New product: MRP rule is hidden and its error is out of view | Medium |
| [x] | T-06 | Products dashboard "without a selling price" does not filter | Medium |
| [x] | T-07 | Quick actions do not open what their names say | Medium |
| [x] | T-08 | New customer profile opens behind the drawer | Medium |
| [x] | T-09 | Table values break across lines | Medium |
| [x] | T-10 | Dashboard card labels run outside the card | Low |
| [x] | T-11 | Billing counter: stock and Hold button problems | Medium |
| [x] | T-12 | Purchase order: messages and labels | Medium |
| [x] | T-13 | Forms behave differently from each other | Low |
| [x] | T-14 | Mobile field clears a wrong number | Low |
| [x] | T-15 | Customer profile: money format, breadcrumb, Anonymise button | Low |
| [x] | T-16 | Small polish items | Low |
| [x] | T-17 | Check before fixing: items not yet confirmed | - |
| [ ] | T-18 | Finish testing | - |

---

## Fix notes for T-01 to T-03
- **T-01:** The mobile is checked on "Next" and the message sits under the mobile box, with the shared-phone tick directly below. Step 2 has a Back button and both steps keep what was typed. A duplicate found at save time returns to step 1. The same-name-same-village case, which showed an API flag and had no way forward, now has a tick box. The shared form dialog now scrolls every error into view (this affects all forms).
- **T-02:** Home reads through a 30 s cache (`apps/web/src/read-cache.js`) that any save empties; alerts, bills and branches are asked once. Home revisit: 0-1 calls. Refresh: 17 calls, none repeated. 12 Home + 12 screen visits in 36 s: 137 calls, no 429. The server limit is unchanged. CORS preflights do not count against it. A 429 now reads in plain words. Changes made by other users can take up to 30 s to show on a revisit (Refresh is immediate).
- **T-03:** Home redraws when the side window closes after a save. Checked: today's sales went from Rs 4,028 to Rs 4,128 with no Refresh.
- **Not done:** new on-screen texts have no Hindi/Marathi or other translations. Integration and e2e tests were not run. T-05's hidden MRP error should now scroll into view, but was not re-checked.
- **Tests:** unit + architecture 945 pass, 8 fail; the same 8 fail on unchanged code under Node 22.
- **More test data:** bills `BOS1/26/000008`, `000009` (Rs 100 each), customers `CUS-00009`, `CUS-00010`.

## Fix notes for the Medium tasks
- **T-04:** Home counts only customers with money due, the same rule as Collections (both showed 2). The assistant's "customers owe" answer uses the same rule (not tried in the browser).
- **T-05:** The `*` on MRP follows the "MRP item" tick. The error shows under the MRP box, in view, with the cursor in it.
- **T-06:** The product list has a new "Needs attention" filter. Dashboard links preset it (or the status filter, or Draft on Price lists). Counts matched the lists.
- **T-07:** Purchase order, Add product and Add customer open their new-record form. Without the right to create, only the screen opens (not tried with such a user).
- **T-08:** The side window closes when something inside it opens another page.
- **T-09:** Tables wrap between words only; amounts, codes, dates and grades such as `10-26-26` stay whole; a narrow table scrolls. A script found no broken value on Purchases, Products, Customers, Stock, Collections or the Sales invoices page.
- **T-11:** The counter's product list shows price and stock. A product known to have no stock is not added. The stock error is written once. Hold was covered because a side-bar style for every `aside` made the payment panel sticky; the panel is now static. The same style would have fixed the panel over the page below 860 px: handled by the same rule, but a narrow window was **not** tested. Also not tried: changing warehouse, selling reserved stock.
- **T-12:** Plain line errors (a half-filled line is no longer dropped silently), a "saved" message, named placeholders, and "No number yet" in the Order column.
- **Not done:** new texts are not translated. Integration and e2e tests not run. Dark theme not checked. Other `aside` elements in the app were not reviewed.
- **Tests:** unit + architecture 953 pass, 8 fail (the same 8 as on unchanged code under Node 22). Typecheck, ESLint and Prettier pass.
- **More test data:** customer `CUS-00011` "QA Drawer Farmer", one more draft purchase order.

## Fix notes for the Low tasks
- **T-10:** Long card labels wrap inside the card, and keep clear of the trend line. No label ran out on Home, the Sales dashboard, the drawer dashboards or the Collections tabs; Home also in Hindi and Marathi.
- **T-13:** The shared form dialog and the purchase lines dialog no longer use the browser's popup: red text, under the box where possible. The purchase dialog now has the fixed Cancel / Save row. The Save colour was the same in all three dialogs measured, so that was not a bug. Other forms that do not use these two dialogs were not changed.
- **T-14:** This changes an earlier rule: leading 0-5 digits were removed as they were typed. Now what is typed stays and the reason shows under it; a pasted `+91` or `0` before a whole number is still dropped. The `maxlength` was removed from mobile boxes so a pasted `+91` number is not cut first. Two old tests were changed to match.
- **T-15:** Profile and credit figures show ₹, "Dues by age" reads "Not due / 0-30 days" with ₹, the breadcrumb reads "Home / Customers" (any screen named like its menu group), and Anonymise sits in its own "Privacy request" box at the foot. With nothing typed, its dialog refuses; no customer was erased.
- **T-16:** "Bill saved" has only Print bill and Next bill. Bar figures use the app's font. No sideways overflow was seen in the Purchases drawer (it could not be reproduced).

## T-17 results
- **Warehouse "20" and "Shop":** one warehouse, code `20`, name `Shop`. Stock showed the code. Stock list, stock details and ledger now show the name. Batch and transfer details still show codes.
- **Inventory "Edit":** not a bug. It opens a stock adjustment, and its tooltip says so.
- **Drawer title faded:** not reproduced.
- **Collections:** a real click opens the side window.
- **Bill numbers:** not a bug. The default prefix is `BOS1/26/`; `INV/2627/` is set by `scripts/env/seed-dev.ts`.
- **Product without HSN:** still open, the product owner has to decide.

## T-18 results
- Sales dashboard tab and all 11 Collections tabs loaded without errors.
- Home "Today's sales" and the Sales dashboard "Sales today" differ correctly: Rs 4,228 with GST before returns, less Rs 28 GST and Rs 500 returns, is Rs 3,700. The Sales card says "net of returns" but not "without GST": suggested wording change, not made.
- Dark theme looked at on the counter and the customer profile only. Hindi and Marathi looked at on Home only. New texts from these fixes are not translated.
- Forms: customer, product and bill were saved again by script after the changes.
- **Not done:** a mobile-size window. The browser window would not resize, and the app does not load inside a frame.
- More test data: bill `BOS1/26/000010` (Rs 100), product "QA Low Task Product".
- Tests: unit + architecture 957 pass, 8 fail (the same 8 as on unchanged code under Node 22).

## T-01: Add customer, duplicate mobile
**Steps:** Customer list → New customer → use a mobile that already exists → Next → Skip for now.
**Actual:** Nothing visible happens (API answers 409). The error is at the bottom of step 2, out of view. It asks for a "shared by family members" tick, which is not on step 2. There is no Back button, and clicking "1. Basic details" did nothing. I had to Cancel and type everything again.
**Done when:** The error is visible at once, next to the mobile field, and the user can get back to step 1 without losing what was typed.

## T-02: Rate limit and Home API calls
**Actual:** "too many requests" on Customers and Inventory during the fast scripted round 3. The default limit is 300 per 60 s (`apps/api/src/app.ts:340`, `apps/api/src/rate-limit.ts`). One Home load makes about 25 GET calls, including alerts 3 times and one call per branch. 
**Not confirmed:** whether a person clicking at normal speed reaches the limit, and whether preflight (OPTIONS) requests count towards it.
**Done when:** Home makes no repeated calls, and normal fast use does not show the error.

## T-03: Home does not refresh after a bill
**Steps:** Home → New bill → save a cash bill → Next bill → Close.
**Actual:** Today's sales stayed ₹3,728. After pressing Refresh it showed ₹3,928.
**Done when:** Figures update when the drawer closes after a change.

## T-04: Dues customer count
**Actual:** Home "To collect ₹919, From 5 customers". Collections "2 customers owe" for the same ₹919.
**Done when:** Both use the same rule, or the labels say what each counts.

## T-05: New product, MRP
**Actual:** "MRP item" is ticked by default, so MRP is required, but the field has no `*`. On Save, the error stayed out of view and the form looked unresponsive.
**Done when:** The required mark follows the tick box, and Save moves to the first error.

## T-06: Products dashboard link
**Steps:** Products → Dashboard → "Products without a selling price (1)".
**Actual:** The list shows all 8 products. The other "To complete" links were not tested.
**Done when:** Each link opens the list with that filter on.

## T-07: Quick action targets
- Purchase order, Add product and Add customer open a dashboard or list, not the new-record form.
- Add customer lands on a dashboard that has no "New customer" button.
**Done when:** Each action opens its form (or the product owner confirms the current behaviour).

## T-08: Profile behind the drawer
**Actual:** After registering from the drawer, the page behind changed to the new profile while the drawer kept showing the list.
**Done when:** The profile is shown in front, or the page behind does not change.

## T-09: Table wrapping (drawer width)
Seen: `₹11,800.0 / 0`, `CGST+SG / ST` (Purchase orders), `SKU- / 000006`, `₹120.0 / 0` (Products), batch expiry date and `₹7,280 / .00` (Stock).
**Done when:** Amounts, codes and dates never break in the middle; the table scrolls or hides columns instead.

## T-10: Card labels
"Orders awaiting goods", "Without selling price", "Expired, still in stock" run past the card edge in the drawer.

## T-11: Billing counter
- A product with 0 stock goes into the cart; the search list shows no stock or price, and rate shows "—".
- The stock error appears twice.
- The Hold button is partly hidden behind the sticky payment panel and sits close to the Ask AI button.

## T-12: Purchase order
- Error text "lines: needs at least 1 entry" is not user language (it appeared when quantity and rate were filled but no product was chosen).
- No "saved" message after saving (Product and Customer show one).
- Supplier and product placeholders are only "-".
- The Order column shows the status ("Draft", "Cancelled") where there is no number yet.

## T-13: Form consistency
- Some forms use the browser's validation popup, others red app text.
- Save is fixed at the bottom in some dialogs and needs scrolling in others.
- Save button colour looked different between dialogs (hover or focus may explain it; check first).

## T-14: Mobile field
**Actual:** After typing `12345` and pressing Next, the field was empty (an error message was shown).
**Done when:** What was typed stays, with the error under it.

## T-15: Customer profile
- Amounts show `0.00` without ₹.
- Breadcrumb reads "Customers / Customers".
- "Anonymise (erasure request)" sits in the same row as everyday buttons. Its confirm step was not tested.

## T-16: Polish
- The "Bill saved" popup has a "Cancel" button with an unclear meaning.
- Some amounts use a monospace font.
- The Purchases drawer showed a small horizontal scrollbar.

## T-17: Confirm before treating as bugs
- Stock shows warehouse "Main branch / 20" while the counter shows "Shop". It may be seed data.
- Inventory says corrections are "never edits" but rows have an Edit button. Check what Edit changes.
- Inventory drawer title looked faded and scrolled once on opening. Seen once only.
- Collections: check whether a real click opens a drawer or a full page. I only opened it by script.
- Product saved without an HSN code (list shows "Missing"). Product owner to decide whether that is allowed.
- Bill numbers `BOS1/26/...` and `INV/2627/...`: probably bill of supply and tax invoice series. Check that the different year formats are intended.

## T-18: Finish testing
- Sales dashboard tab.
- Collections by real click, and its other tabs.
- The other Products "To complete" links.
- Rounds 2 and 3 of the actual forms by hand.
- Dark theme, Hindi/Marathi, and a mobile-size window.

## Test data created (local dev database only)
Bill `BOS1/26/000007` (₹200 cash), one draft purchase order (₹400), product `SKU-000007` "QA Test Seed 1kg", customer `CUS-00008` "QA Test Farmer".
