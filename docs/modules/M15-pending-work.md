# M15 AI & Intelligence - what is left, and what to check before relying on it

Updated: 2026-11-12. Branch `72-m15-ai-intelligence`. Companion to `M15-status.md` (the use-case table); this note is the hand-over: what is NOT done, why, what needs a decision, and what was never tried in a real browser.

State when this note was written: 49 use cases, 30 DONE, 4 PARTIAL, 15 PENDING (see `M15-status.md`; DONE means the backend, the API and the tests exist, not that a screen exists for it).

## 1. The 4 use cases still PARTIAL

| UC                                    | What is left                                                           | Why it was not done                                                                                                            | What it needs                                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| UC-250 Natural-language reports       | Drawing a chart                                                        | The API already returns the rows a chart needs (`table` in the answer of `POST /ai/reports/run`); nothing draws them           | A chart in the AI screen (`apps/web/src/pages/ai.js`), then mark DONE                                                                           |
| UC-249 Business assistant             | Streaming of the answer; Marathi voice                                 | The chat is a whole-JSON tool loop in the browser and the `claude-cli` provider cannot stream; voice is UC-265 (R8)            | Change the browser client and the API provider path together; voice with UC-265                                                                 |
| UC-263 Expiry and liquidation         | A DRAFT purchase return to the supplier                                | M06 purchase returns post stock and books in one step and have no draft state, so the plan shows the return as a manual action | Add a DRAFT state to M06 purchase returns (migration + guard + port), then let M15 create the draft after approval                              |
| UC-269 Action authorization and audit | Message draft, accounting draft, purchase-return draft as action types | The message draft is UC-267 (PENDING); the return draft needs the M06 change above; no accounting-draft port exists            | UC-267, the M06 draft return, and an M10 draft-voucher port; each is one more entry in the action registry (`modules/ai/src/domain/actions.ts`) |

## 2. The 15 use cases still PENDING

- **Need a decision first:** UC-266 supplier-invoice OCR (which OCR provider, where documents are stored, retention), UC-257 weather alerts (which weather data source), UC-267 marketing message drafts (the draft part can be built now, like the campaign draft of UC-260; sending stays in M14 and needs a provider that does not exist yet).
- **Need expert review before they may ship (D3301 tier T3):** UC-254 pest and disease from photo, UC-255 product recommendation for the problem, UC-256 crop advisory. Do not release without agronomy sign-off and a vetted knowledge source.
- **Other release:** UC-264 multilingual product search (R5, belongs with the catalogue search, not with the AI), UC-265 voice input (R8).
- **Draft, unapproved use cases:** UC-G09 label scan, UC-G10 document classification, UC-G11 village demand model (the suppressed-village demand view of UC-251 is the privacy-safe base), UC-G12 shortage map, UC-G13 staff training assistant, UC-G14 expansion simulator, UC-G16 shelf camera.

## 3. Decisions the owner has to confirm (defaults chosen by the build, not by the documents)

- Monthly strategy and quarterly roadmap thresholds (UC-268): 5% growth band, 10% cap, 1 margin point, 10 low-stock products, 20% / 5% shares, collections 60% / 80%. They are in `modules/ai/src/domain/strategy.ts`; the method name is `strategy-rules-1` and is readable at `GET /ai/strategy-method`.
- Approval rules for bigger changes (UC-383): a price change above 10% and a discount above 25% are tier T3 and need two people; thresholds are constants in `modules/ai/src/domain/actions.ts`. The daily reorder proposals look 30 days of cover ahead (`apps/api/src/ai-reorder-plan.ts`).
- Plan quota (UC-270): taken from the plan entitlement `limit.ai_quota_units` (1 unit = 1 AI call). It is synced into M15 in the daily pass and on `GET /ai/quota`, so a plan change reaches the check at the next sync.
- Payroll date (last day of the month) and GST due day (the 20th) in the cash-flow outlook (UC-377) are assumptions and are stated in the answer.
- The consent purpose used for payment reminders in the collection plan (UC-259) is TRANSACTIONAL (`apps/api/src/ai-feeds.controller.ts`).
- Who can execute a transfer: tokens are bound to the person who approves, and with the default roles only the franchise admin holds `ai.recommendation.decide`, `inventory.transfer` and `pricing.manage` together. A branch manager designated to approve a transfer cannot execute it unless the owner designates themself or grants the manager `inventory.transfer`.

## 4. Known limits (written in the use-case notes too)

- Delivery of the daily digest and the weekly insights is the in-app inbox (`GET /ai/inbox`). This system has no staff-messaging provider (M14 sends to customers and no provider is configured), so there is no SMS / WhatsApp to staff.
- The credit-extension alert, the bill-entry price check and the sale-time alerts appear at the next scheduled pass or when the screen calls the check endpoint, because the core modules never call M15.
- A price proposal for a product that is on its default price becomes a one-line DRAFT price list that applies to nobody until a person assigns and publishes it (M04 has no draft of a default price).
- Transfer cost uses a franchise setting (cost per unit); there is no distance data, so distance is reported as not available. Benchmarking against other franchises (SRC-265) is left out: it needs a privacy review and new ids.
- The boosted-stump challenger model cannot extrapolate beyond the range of a product's own history; the back-test keeps it from being recommended for steadily growing products.

## 5. Not verified in a real browser

- `apps/web/src/pages/ai.js` (screen "AI & intelligence": Inbox, Today, Recommendations, Risks & cases, Forecast accuracy, Settings) passes lint and syntax checks only. It has not been opened in a browser, and it does not yet cover the routes added later (report drafts, strategy, health score, forecast table, villages, season plans, data-quality dashboard, shadow and promotions, repeat-purchase and campaign drafts, credit history, collection plan, price check, cash outlook, budget scenarios, action proposals and co-approval, designated approvers, evaluation report).
- To test it: the API on port 4000 must run the current code (the dev API found on 4000 was started from older code and had none of the `/ai` routes, and the dev database was missing migrations 0031 to 0055, which have now been applied). Sign in as `a.owner@demo-a` (dev password in `scripts/env/dev-constants.ts`). Set `AI_APPROVAL_SECRET` (32+ characters) before starting the API, or approve and execute answer 503.
- The scheduled pass runs from `apps/api/src/scheduler.ts` only when `CRM_SCHEDULE_MINUTES` is set; the owner can run it now with `POST /ai/jobs/run`.

## 6. How the work was done (for the next person)

- M15 imports no other module. Other modules expose small read-only ports (`ai-feeds.ts` files) or draft-only ports, called from the API layer (`apps/api/src/ai-*.ts`). The core never calls M15.
- Migrations 0055 to 0059 are the M15 schema (`ai.*`); they are applied to the dev database. Further schema changes go to 0060 and later.
- A finding is shown only to people who hold the permission its kind needs (`KIND_PERMISSION` in `modules/ai/src/application/governance.ts`). Add a kind there, and to the CHECK of `ai.risk_signal`, whenever a new kind of finding is added.
- Every AI call goes through `assertAiAllowed` (kill switch, quota) and `logInvocation` (audit). The conversation text is never stored.
- Tests: 247 M15 tests (unit, PostgreSQL integration, HTTP) were run together and passed on 2026-11-12; run them with `--test-concurrency=1`, never several DB test files in parallel.
