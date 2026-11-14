# M15 AI & Intelligence - what is left, and what to check before relying on it

> **Reconciliation note (2026-11-13, Prompt 03 documentation audit).** This hand-over note was written on 2026-11-12 and is **not** updated since. Commit `8994477` ("finish the 4 partial and all 15 pending use cases (49 of 49 done)") and `M15-status.md` now report all 49 use cases DONE, which the note below does not reflect. DONE in the tracker means backend, API and tests exist, not that a screen exists, that the tests were run in a real browser, or that an owner accepted it. The unvalidated-browser and agronomy sign-off items below are still open until evidence says otherwise. Use `M15-status.md` for current status and treat this file as history.

Updated: 2026-11-12. Branch `72-m15-ai-intelligence`. Companion to `M15-status.md` (the use-case table); this note is the hand-over: what is NOT done, why, what needs a decision, and what was never tried in a real browser.

State when this note was written: 49 use cases, 30 DONE, 4 PARTIAL, 15 PENDING. Since then (2026-11-12) the 4 PARTIAL ones were finished: 34 DONE, 0 PARTIAL, 15 PENDING (see `M15-status.md`; DONE means the backend, the API and the tests exist, not that a screen exists for it).

## 1. The 4 use cases that were PARTIAL are now DONE (2026-11-12, branch 74)

| UC     | What was done                                                                                                                                          | What is still outside it                                                                                       |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| UC-250 | Reports tab in the AI screen: summary, bar chart (pure model `apps/web/src/chart-model.js`) and the table                                              | Not opened in a real browser                                                                                   |
| UC-249 | Streaming: `POST /assistant/chat/stream` (SSE) and the browser client; fallback to the whole answer                                                    | Marathi voice is UC-265 (R8). The CLI provider cannot stream and answers in one piece. Not opened in a browser |
| UC-263 | M06 purchase return DRAFT (migration 0060, `/procurement/purchase-return-drafts`), the expiry plan offers it, `POST /ai/recommendations/expiry-return` | A batch received without a posted bill has nothing to return against, so no proposal is made                   |
| UC-269 | Registry of seven actions: purchase-return draft (M06), journal voucher draft (M10), message draft (M14) with proposers, checks, tiers and tests       | See the notes below                                                                                            |

Notes on UC-269: the accounting entry is typed by a person (accounts, amount, reason); the AI does not decide what to book, because the chart of accounts has no rule that would make an AI-chosen entry safe (stock write-offs belong in M05 so the ledger and the books agree; customer bad debts have their own M09 write-off flow). The message draft is made from an APPROVED campaign draft (UC-260); the free-standing marketing draft with generated text is UC-267 (still PENDING, needs a decision on the message provider).

## 2. The 15 use cases that were PENDING are now DONE (2026-11-12, universal defaults)

All 49 use cases are DONE. Where the owner would normally decide, the universal default below was used; each is written in the use case's own row of `M15-status.md` and can be changed.

- **Providers:** vision/OCR use the Anthropic Messages API with the key already configured for the assistant, behind a port; with none configured the feature answers 503 and never invents output. Weather uses Open-Meteo (no key; only latitude and longitude are sent).
- **Retention:** 8 years for filed documents (date kept in `ai.ocr_document.retain_until`; M03 does not enforce it). Photos for pest, shelf and label checks are not kept, only a hash.
- **Expert-reviewed (UC-254/255/256):** advisory only; content only from APPROVED knowledge entries with source, version and a reviewer who is not the author; below 60 percent confidence the answer is "ask an expert". **Production starts empty: an agronomist must supply the entries and a second person approve them, and a labelled photo set is needed to measure accuracy.**
- **Not done inside these use cases:** a message provider for SMS/WhatsApp (sending stays in M14), supplier-to-product alias memory for invoice OCR, a catalogue duplicate check for label scans, pg_trgm for search, handing the voice cart to billing.
- **Nothing here was opened in a real browser.**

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

- `apps/web/src/pages/ai.js` (screen "AI & intelligence": Inbox, Today, Recommendations, Reports, Risks & cases, Forecast accuracy, Settings) and the streamed assistant bubble (`assistant.js`, `api.js`, `stream.js`) passes lint and syntax checks only. It has not been opened in a browser, and it does not yet cover the routes added later (report drafts, strategy, health score, forecast table, villages, season plans, data-quality dashboard, shadow and promotions, repeat-purchase and campaign drafts, credit history, collection plan, price check, cash outlook, budget scenarios, action proposals and co-approval, designated approvers, evaluation report).
- To test it: the API on port 4000 must run the current code (the dev API found on 4000 was started from older code and had none of the `/ai` routes, and the dev database was missing migrations 0031 to 0055, which have now been applied). Sign in as `a.owner@demo-a` (dev password in `scripts/env/dev-constants.ts`). Set `AI_APPROVAL_SECRET` (32+ characters) before starting the API, or approve and execute answer 503.
- The scheduled pass runs from `apps/api/src/scheduler.ts` only when `CRM_SCHEDULE_MINUTES` is set; the owner can run it now with `POST /ai/jobs/run`.

## 6. How the work was done (for the next person)

- M15 imports no other module. Other modules expose small read-only ports (`ai-feeds.ts` files) or draft-only ports, called from the API layer (`apps/api/src/ai-*.ts`). The core never calls M15.
- Migrations 0055 to 0059 are the M15 schema (`ai.*`); they are applied to the dev database. 0060-0066 add the drafts in the owning modules (0060), weather (0061), search and marketing (0062), OCR documents (0063), agronomy knowledge (0064), analytics (0065) and training and shelf checks (0066); 0060 (`procurement.purchase_return_draft`, `comms.message_draft`) and widens the recommendation and policy checks; it is NOT yet applied to the long-lived dev database (`npm run db:migrate`). Further schema changes go to 0061 and later.
- A finding is shown only to people who hold the permission its kind needs (`KIND_PERMISSION` in `modules/ai/src/application/governance.ts`). Add a kind there, and to the CHECK of `ai.risk_signal`, whenever a new kind of finding is added.
- Every AI call goes through `assertAiAllowed` (kill switch, quota) and `logInvocation` (audit). The conversation text is never stored.
- Tests: 247 M15 tests (unit, PostgreSQL integration, HTTP) were run together and passed on 2026-11-12; run them with `--test-concurrency=1`, never several DB test files in parallel.
