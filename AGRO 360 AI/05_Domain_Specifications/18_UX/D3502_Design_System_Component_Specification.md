# D3502 — Design System & Component Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored baseline. Visual values are proposals pending brand and usability validation. |
| Owner / reviewers | UX lead (owner); Frontend lead, Accessibility reviewer, Product owner |
| Sources | D3501; Doc 08; Technology Specification V2 (React + TypeScript + Vite) |
| Depends on | D3501; frontend stack |
| Required before | Frontend build (R0 shell) |

## 1. Principles
Speed at the counter first; clarity over decoration; the same pattern for the same job everywhere; state is always visible (loading, saved, error, offline, unsynced); destructive and financial actions are explicit; every colour has a non-colour cue; everything is themeable per tenant for white-label (UC-424).

## 2. Design tokens (CSS variables; values are proposals)
| Group | Tokens |
|---|---|
| Colour (semantic) | `--color-bg`, `--color-surface`, `--color-text`, `--color-text-muted`, `--color-primary`, `--color-primary-contrast`, `--color-success`, `--color-warning`, `--color-danger`, `--color-info`, `--color-border`, `--color-focus` |
| Typography | Font stack with Devanagari support (system UI + Noto Sans Devanagari fallback); scale 12/14/16/18/20/24/32; line-height 1.4–1.6; tabular numerals for money and quantity |
| Spacing | 4-px grid: 4, 8, 12, 16, 24, 32, 48 |
| Radius / elevation | 4, 8 px; three elevation levels |
| Density | `comfortable` (default) and `compact` (tables, POS) |
| Motion | 100–200 ms; respects reduced-motion |
| Breakpoints | 360, 768, 1024, 1366, 1920 |
Light and dark themes defined by semantic tokens; tenant theme may override primary colour and logo only within contrast limits (automated contrast check on save).

## 3. Core components
| Component | Key behaviours / states |
|---|---|
| Button (primary, secondary, danger, link, icon) | default, hover, focus, active, disabled, loading; one primary per view; danger needs confirm |
| Text/number/money/quantity input | label, hint, error, prefix/suffix (currency, UOM); decimal precision enforced; paste-safe |
| Select / combobox / async search | keyboard first; recent items; shows code + name; Devanagari search |
| Date / period picker | business-date aware; locked-period indication |
| Table / data grid | sticky header, column resize/hide, sort, filter, saved views, row selection, inline edit, virtualisation, keyboard navigation, export |
| Form layout | sections, inline validation on blur and submit, unsaved-changes guard, optimistic-lock conflict message |
| Dialog, drawer, popover, tooltip | focus trap, escape to close, return focus |
| Toast / banner / inline alert | severity, persistence rules, no auto-dismiss for errors |
| Badge / status chip | fixed vocabulary per entity (DRAFT, APPROVED, …) from D2710 with icon + text |
| Tabs, breadcrumbs, pagination, stepper | |
| Card / KPI tile | value, trend, source, last-updated, insufficient-data state (no fake numbers) |
| Empty / loading (skeleton) / error states | each screen defines all three |
| File upload | type/size limits, malware-scan state, progress |
| Audit timeline | who/what/when/before-after for any record |
| Approval panel | evidence summary, payload hash indicator, approve/reject with reason |

## 4. POS-specific components
Barcode/scan input (always focused, beep/flash feedback); product search with batch/expiry hints; cart table (qty, price, discount, tax, batch) with keyboard edit; tender panel (cash, UPI, credit, split, change due); batch picker (FEFO default, near-expiry warning); customer chip with credit status; shortcut bar (F-keys configurable); numeric keypad for touch; hold/resume tray; receipt preview; shift status; offline/unsynced indicator.

## 5. Patterns
- Save model: explicit Save for documents; autosave only for drafts with visible "saved" state.
- Confirmation: required for cancel, reverse, delete-like actions; shows impact (stock, money) before confirm.
- Errors: show stable error code, human message, field-level detail, and what to do next; never raw exceptions.
- Concurrency: stale-version message with "reload" and diff where possible.
- Permissions: hide what a role can never do; disable-with-reason for state-dependent actions.
- Long operations: progress and background indicator; never block the POS.
- Offline (later): banner with unsynced count and last sync time; blocked actions explain why.
- Money/quantity display: right-aligned, tabular, unit and currency shown, locale formatting, no floating-point formatting errors.

## 6. Accessibility
WCAG 2.2 AA target; focus order = visual order; focus visible ≥ 3:1 contrast; targets ≥ 24 px (touch POS ≥ 44 px); aria roles for grids, dialogs, live regions (toasts); labels for icon buttons; error summaries; skip links; no keyboard traps; automated axe checks in CI plus manual screen-reader passes on key journeys.

## 7. Localisation
All strings in message catalogues with ICU plurals; no concatenated sentences; layout tolerates 40% longer text; Devanagari line-height tested; date/number/currency via Intl with tenant locale; product and customer names stored in original script; transliteration search helpers.

## 8. Print and receipts
Thermal 58/80 mm layouts and A4 invoice layouts as templates (UC-043); fonts embedded for Devanagari; preview equals print; QR/barcode rendering rules; language per document setting.

## 9. Tooling and governance
Component library in `packages/ui` (React + TypeScript), documented in Storybook with all states; visual regression and a11y checks in CI; versioned releases with changelog; design tokens exported from a single source; contribution and review rules; deprecation policy.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3502-OD-01 | UI library base (headless primitives vs full kit) | Frontend lead |
| D3502-OD-02 | Brand palette, logo, tenant theming limits | Product + Brand |
| D3502-OD-03 | Desktop packaging (PWA vs desktop shell) for POS | Architect |
| D3502-OD-04 | Languages at launch | Product |

## 11. Acceptance criteria
- AC-D3502-01: Every component has documented states and passes automated a11y checks.
- AC-D3502-02: POS components meet keyboard-only operation tests.
- AC-D3502-03: Hindi/Marathi rendering verified on target devices.
- AC-D3502-04: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
