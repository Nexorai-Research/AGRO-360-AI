> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 09 Business Tool Execution Architecture

## 1. Verified today

Two separate mechanisms exist.

**A. Chat tools (browser-executed).** 14 tools in `assistant-core.ts` `TOOLS`, run by `assistant-tools.js` with the user's token. Reads: `get` (allow-listed GET), `find_screen`, `see_screen`. UI: `navigate`, `open_customer`, `fill_field`, `search_page`, `highlight`, `set_theme`, `set_language`, `toggle_header`. Writes: `add_customer` (needs `customer.create`), `record_payment` (needs `receipt.create`), `sign_out`, each after a Yes/No card showing values read back from the API. The browser checks `ctx.perms` first and the API checks again. Argument validation is hand-written in the browser. The server checks tool names only.

**B. M15 action registry (server-side).** `ACTIONS` with 7 kinds (reorder via requisition draft, price revision, discount, transfer, purchase return, journal voucher, message), tiers T0-T3, `needsSecondApprover`, `mayApprove`, policies in `ai.approval_policy`, HMAC approval token bound to `{tenant, actor, action, target, payloadHash, toolVersion, policyVersion, expiry}`, single use, rows in `ai.approval`/`ai.recommendation`, drafts created in owning modules (migration 0060: "drafts in owning modules"). Reached through `ai-actions.controller.ts` (1,129 lines), not through chat.

## 2. Gap

The chat can talk and click but cannot reach mechanism B; mechanism B has strong controls but no conversational entry. The two risk models differ (browser card vs token). Unifying them is the main design task of Phase 4.

## 3. Target execution model **[P]**

```
model tool_use
   -> server: name in catalogue? version? args valid (schema)? user has every permission in ToolMeta.permissions?
   -> tier decision:
        read / ui                 -> return to browser for execution (as today)
        write T2 (draft)          -> server creates proposal; browser card; execute -> DRAFT only, never posted
        write T3 (financial/reg.) -> proposal + qualified approver (existing second-approver rules) + approval token
        PROHIBITED                -> refuse, log DENIED
   -> execute via owning module public port, idempotency key = proposalId
   -> result as tool_result; decision-log row (tool, version, outcome, hashes)
```

## 4. Rules

1. **Least power.** The assistant gets the caller's permissions, never more; a service identity never executes on the user's behalf.
2. **Drafts, not postings.** The assistant produces drafts (PO/requisition, return, voucher, message). Posting, payment gateway calls, tax filing and payroll stay human-only **[P policy]**. Exception to decide: `record_payment` exists today and posts a receipt; keep with card, classify T3 or T2 (R-07).
3. **Server-side confirmation for new write tools.** The browser card remains for UX but is not the control; the control is the approval token (G1 fix).
4. **Idempotent.** Execute requires an idempotency key; a repeated execute returns the first result (existing kernel idempotency).
5. **Bounded loops.** Max tool calls per turn (proposal 8) and per conversation; no tool chains that write after reading untrusted content without a card.
6. **Read scope.** The `get` allow-list stays; the allow-list is enforced only in the browser (the browser calls the API directly), so sensitive endpoints must rely on their own permissions and the personal-data rules in `10`. The API cannot tell an assistant-originated read from a screen read today; a request header such as `x-assistant-origin: 1` would let it apply stricter response shaping **[P, R-10]**.
7. **Result shaping.** Truncation (`shrink`) and classification-based redaction before results re-enter the model.
8. **Registry as single source.** A test asserts `TOOLS` (chat) equals the browser tool map and the catalogue (partly enforced today: "a name here must exist in assistant-tools.js").
9. **Kill switches.** Franchise switch, per-tool switch (`ai.setting`), plan quota, all checked server-side before a proposal and before execution **[V for chat guard, P for execute]**.

## 5. Tool catalogue additions proposed (not committed)

| Candidate                                                                  | Kind       | Tier  | Backing capability **[V]** |
| -------------------------------------------------------------------------- | ---------- | ----- | -------------------------- |
| `business_snapshot`                                                        | read       | T0    | `GET /context/ai`          |
| `stock_expiry_risk`, `forecast_explain`, `credit_risk`                     | read       | T0/T1 | `/ai/*` routes             |
| `search_products`                                                          | read       | T0    | `/ai/search/products`      |
| `draft_reorder`, `draft_purchase_return`, `draft_message`, `draft_voucher` | draft      | T2/T3 | action registry            |
| `scan_document`                                                            | multimodal | T1    | `ai-ocr`                   |
| `remember` / `forget`                                                      | memory     | T1    | Phase 8                    |
| `ask_knowledge`                                                            | read       | T0/T3 | Phase 9                    |

POS billing by the assistant, price changes executing directly, and stock adjustments are **not** proposed.
