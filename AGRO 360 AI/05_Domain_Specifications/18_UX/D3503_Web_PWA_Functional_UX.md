# D3503 — Web / PWA Functional UX

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored screen-level functional UX. Requires usability validation (D3505). Not approved. |
| Owner / reviewers | UX lead (owner); Frontend lead, Product owner, QA lead |
| Sources | D3501, D3502, Doc 08/UIUX; D2706, D2709; UC catalogue |
| Depends on | D3501–D3502; API contracts |
| Required before | Web release (R0 shell onward, R3 POS) |

## 1. App shell
Left navigation (by permission), top bar (branch switcher, global search, notifications, sync/online state, user menu), content area, command palette (Ctrl+K), toasts, help/assistant entry. Branch/shift context always visible. Responsive: desktop-first for POS/back-office, tablet/phone layouts for owner and manager views. PWA: installable, cached shell, safe offline fallbacks for read-only views (authoritative offline posting belongs to the edge runtime — D3202).

## 2. Screen patterns
| Pattern | Used for | Behaviours |
|---|---|---|
| List | Products, invoices, POs, customers | Filters, saved views, bulk actions, export, keyboard navigation, status chips |
| Detail | Any record | Header (identity, status, key totals), action bar, tabs (Details, Lines, History, Documents, Audit) |
| Editor | Create/edit documents | Section layout, inline validation, line grid with keyboard entry, totals panel, unsaved guard, optimistic-lock conflict dialog |
| Wizard | Onboarding, import, period close | Steps, validation per step, resume later |
| Approval inbox | Approvals queue | Cards with evidence, approve/reject, reason, bulk for safe types |
| Dashboard | Owner/manager | KPI tiles (D2906), trends, drill-down, "insufficient data" states |
| Report | Registers, statements | Parameters, preview, export, schedule |

## 3. Key screens (functional specification highlights)
- **POS:** one screen; scan/search always focused; cart grid; batch hints (FEFO, near-expiry warning); customer chip with credit status; discounts within limit with approval prompt; tender panel with split payments; hold/resume; finalise returns invoice with print; keyboard shortcuts configurable; no navigation away without confirmation; error states for stock/price/compliance with next steps (D2706 codes).
- **Goods receipt:** PO selection, line grid with received/accepted/rejected/damaged, batch and expiry capture, discrepancy prompts, label scan helper (later), post confirmation showing stock effect.
- **Inventory:** availability by warehouse/batch, near-expiry board, adjustment request with approval, count sheets, transfer flow.
- **Purchase order:** supplier selection, line editor with last price hints, approval status, send, revise.
- **Customer 360 and credit:** summary, ledger, receive payment with allocation preview, reminders, promises, hold status.
- **Finance:** voucher entry, journal viewer with source drill-down, trial balance/P&L/BS with period selector, period close checklist, bank reconciliation workspace.
- **Compliance:** licence register with expiry badges, registers, recall workspace.
- **Settings:** users/roles matrix, branches/warehouses, series, tax config, templates, devices, integrations.
- **Platform console (SA):** tenants, plans, usage, support sessions.

## 4. States every screen defines
Loading skeleton, empty (with next action), error (with code and retry), no-permission, stale-data/conflict, read-only (locked period, finalised document), offline/degraded, long-running job progress.

## 5. Workflow affordances
Contextual next actions (e.g., after GRN → "Enter bill"); links between source and derived documents; inline explanations of rules (why blocked); confirmation dialogs show impact before destructive/financial actions; undo only where the domain supports it (otherwise reversal flows); autosave for drafts with visible state; duplicate document guard.

## 6. Performance and quality targets (hypotheses)
POS interactions < 100 ms perceived for scan-to-line; list pages first paint < 2 s on reference hardware; large tables virtualised; bundle budgets per route; error budget for client exceptions; telemetry for slow interactions (Doc 22) without personal data.

## 7. Security in UI
No secrets in client; tokens in memory/secure cookies per decision; permission-aware navigation but server-enforced; CSRF/CSP; session timeout with draft protection; sensitive fields masked with reveal-on-demand and audit.

## 8. Tests
Component and page tests; keyboard-only POS flow tests; accessibility checks; cross-browser; visual regression; contract tests against OpenAPI mocks; E2E journeys (D3702); localisation overflow tests.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3503-OD-01 | Desktop shell vs browser for branch POS | Product + Architect |
| D3503-OD-02 | Supported browsers/devices matrix | Product + Frontend |
| D3503-OD-03 | Token/session storage approach | Security |

## 10. Acceptance criteria
- AC-D3503-01: Every screen in release scope has all states in §4 implemented.
- AC-D3503-02: POS completes core journeys using keyboard only.
- AC-D3503-03: Reviewer records decision after usability tests.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
