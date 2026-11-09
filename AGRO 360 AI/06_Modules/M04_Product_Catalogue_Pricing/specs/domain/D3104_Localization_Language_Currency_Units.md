# D3104 — Localization: Language, Currency & Units

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for product/UX review. Translations require native-speaker review. Not approved. |
| Owner / reviewers | Product owner (owner); UX lead, Frontend lead, Finance owner, Language reviewers |
| Sources | D3501, D3502, D2901; UC-279; feature SRC-009 |
| Depends on | D2901; D3101 |
| Required before | R4 (English + first local language), international release later |

## 1. Scope
UI and document languages, translation workflow, locale formats (numbers, dates, currency), time zones, calendars, units of measure and area, search across scripts, and multi-currency boundary.

## 2. Languages
Launch candidates: English, Hindi, Marathi (owner decision D3501-OD-01). Fallback chain: user language → tenant default → English. Mixed-language data is normal: product names, village names and notes stay in the language entered; the UI language does not translate user data. Right-to-left languages not in scope.

## 3. Translation management
Strings externalised in message catalogues (ICU MessageFormat) with stable keys; no concatenation; context notes for translators; plural/gender handled by ICU; translation memory and glossary (D2701 terms: agro vocabulary approved by native speakers); status per string (NEW, TRANSLATED, REVIEWED, APPROVED); build fails on missing keys for launch languages; tenant-level overrides for labels (e.g., "Udhari") limited to an allow-list; documents (invoice, receipt, statements) have their own template language setting. Machine translation may draft only; humans approve.

## 4. Formats
Numbers and dates formatted by locale (Intl) but **stored canonically** (decimal strings, ISO dates/UTC). Indian digit grouping available as a locale option; native numerals optional per user. Currency: ISO 4217 code with minor-unit precision from a table; single currency per tenant at launch; amount-in-words generators per language on invoices (templates reviewed by native speakers and the tax advisor). Rounding rules per currency.

## 5. Time and calendar
Store UTC; display in branch time zone (IANA); business dates and cut-offs per branch; financial year start configurable; seasons (Kharif/Rabi/Zaid) as configurable regional calendars; festival/event calendar is data (UC-G01). Local calendar systems are display options only.

## 6. Units
UOM master with dimension, precision and symbol per language; conversion factors versioned (D2901); area units (acre, hectare, guntha, bigha etc.) and traditional weights (quintal, maund) defined as UOM data with exact factors confirmed by the domain expert; displays use the user's preferred units while storage stays in base units.

## 7. Search and input
Transliteration-aware search (Latin ↔ Devanagari) using normalisation tables and trigram matching; phonetic variants for names; input method friendly fields; voice input later.

## 8. Fonts and rendering
Devanagari-capable fonts embedded for web and PDF; line-height tested; thermal printer code pages/bitmap rendering for Devanagari verified per printer model (D3404).

## 9. Multi-currency boundary
Out of launch scope. Design hooks: currency on money fields (already in D2702), exchange rate table, revaluation accounts reserved; enabling requires a new decision and finance spec.

## 10. Tests
Missing-key build failure; pseudo-locale for overflow; plural rules; Indian digit grouping; amount-in-words samples per language; transliteration search recall; font rendering on target devices and printers; date/time zone boundary at midnight; unit conversion display vs storage.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3104-OD-01 | Launch languages and default | Product owner |
| D3104-OD-02 | Native-speaker review process and owner | Product + UX |
| D3104-OD-03 | Traditional units list and factors | Domain expert |
| D3104-OD-04 | Multi-currency timing | Finance + Product |

## 12. Acceptance criteria
- AC-D3104-01: All UI strings and templates exist and are approved in launch languages.
- AC-D3104-02: Formats and conversions pass test cases; storage remains canonical.
- AC-D3104-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
