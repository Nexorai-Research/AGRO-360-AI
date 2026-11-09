# D3505 — Usability & Accessibility Test Plan

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored plan. No usability or accessibility test has been performed. Targets are placeholders to be agreed. Not approved. |
| Owner / reviewers | UX lead (owner); QA lead, Accessibility reviewer, Product owner |
| Sources | D3501–D3504, D3702; WCAG 2.2 AA target |
| Depends on | D3502–D3504 |
| Required before | UX acceptance for each release |

## 1. Objectives
Show that target users can complete critical tasks quickly, correctly and confidently in real conditions (shop counter, poor lighting/connectivity, local languages) and that the product is accessible.

## 2. Usability testing
| Item | Plan |
|---|---|
| Participants | 5–8 per persona per round: cashiers, keepers, managers, owners, accountants, field officers; farmers for portal/app; mix of experience and age; native Marathi/Hindi/English users |
| Environments | Lab with prototypes early; on-site at shops with real hardware (scanner, printer) for build candidates |
| Tasks (examples) | Sell items with split payment; handle a near-expiry batch; receive goods with a discrepancy; approve a PO; process a return; close the day; find a farmer's dues; send a payment reminder |
| Method | Moderated think-aloud for new flows; unmoderated task runs for stable flows; timed benchmarks for POS; A/B for alternatives when needed |
| Metrics | Task success (unassisted), time on task, errors/wrong-batch rate, SUS or similar satisfaction score, critical incidents, number of assists, subjective confidence |
| Targets | Set after baseline round with owner (examples to agree: ≥ 90% success on core tasks; POS line entry time within agreed budget; zero critical errors in money/stock tasks) |
| Output | Findings with severity, evidence (notes/video with consent), recommendations, retest plan |
Severity: Critical (task impossible or financial error), Major, Minor, Cosmetic. Critical/Major must be fixed or accepted by the owner before release.

## 3. Accessibility testing
- Automated: axe/Lighthouse in CI on every component story and key pages; colour-contrast checks; tab-order and ARIA lint.
- Manual: keyboard-only runs of all core journeys; screen-reader passes (NVDA/JAWS on Windows, TalkBack on Android) for POS, forms, tables, dialogs; zoom to 200%; reduced motion; high-contrast mode; focus visibility.
- Content: plain language, error messages that explain recovery, label clarity, consistent terminology (D2701).
- Standards target: WCAG 2.2 AA for web; platform guidelines for mobile. Conformance claims only after an accredited review; until then reports list issues and status.

## 4. Field and environmental testing
Poor connectivity and offline transitions; bright light/low light screens; low-end hardware performance; dusty/greasy hands (touch accuracy, large targets); noisy environment (alerts visible, not sound-only); thermal printer output legibility in Devanagari; power cuts; shared-device scenarios.

## 5. Localisation testing
All launch languages: truncated text, wrapping, number/date formats, transliteration search, voice/IME input, printed documents; linguistic review by native speakers.

## 6. Process and cadence
Round 0 (before design freeze): prototype tests; Round per release candidate: usability + accessibility regression; post-release feedback loop (support tickets, in-app feedback, session telemetry without personal data). Findings tracked in the same defect system with UX tags; accessibility defects have SLAs.

## 7. Ethics and consent
Informed consent for recordings; no personal data of real customers in test sessions; compensation policy; data retention for recordings; participant privacy.

## 8. Roles
UX researcher (plan/moderate), QA (accessibility and regression), Developers (fixes), Product owner (acceptance), Native-language reviewers.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3505-OD-01 | Numeric targets for success, time and satisfaction | Product + UX |
| D3505-OD-02 | Recruitment partners and budget | Product owner |
| D3505-OD-03 | External accessibility audit timing | Product + Legal |
| D3505-OD-04 | Support channels for accessibility feedback | Support lead |

## 10. Acceptance criteria
- AC-D3505-01: Core journeys meet agreed targets with real users on target hardware.
- AC-D3505-02: No open Critical/Major usability or accessibility findings at release.
- AC-D3505-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
