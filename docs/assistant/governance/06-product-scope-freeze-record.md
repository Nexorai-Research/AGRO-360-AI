# 06 Product Scope Freeze Record

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

Frozen from `prs/` (not regenerated). Changes only through `10`.

## 1. Frozen product baseline

| Item                  | Frozen content                                                                                                        | Document                   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Vision and objectives | 12 objectives PO-01 to PO-12                                                                                          | `prs/01`                   |
| Product requirements  | 141 functional, 15 non-functional, 15 security requirements; 26 use cases; 11 personas (9 verified roles, 2 proposed) | `prs/04`, `05`, `03`, `14` |
| MVP scope             | 80 functional requirements: the existing assistant made safe, grounded and measurable                                 | `prs/15`                   |
| Release boundaries    | MVP 80, R1 50, R2 7, ADV 2, FUT 2 requirements                                                                        | `prs/16`                   |
| Decided product scope | AGRO 360 AI agro-retail only (PD-02, 2026-11-18)                                                                      | `decisions/README.md`      |

## 2. Excluded functionality (frozen)

- School Management, Pharma Store Management and Hotel Management: excluded for this initiative and **all future implementation prompts**. No requirement, component, module, contract or test refers to them (`validation/01`).
- Out of scope releases: autonomous execution of high-impact actions; posting, supplier payments, payroll and tax filing by the assistant; price changes taking effect; POS billing by the assistant; platform administration; cross-tenant learning; replacing the existing assistant (`prs/16`, `prs/08`).
- ADV and FUT features (3D appearance, camera preview, AR, voice notes, real outbound messaging by the assistant) never block MVP or R1.

## 3. Decisions frozen with the scope

Chat requires `ai.assistant.use` with default grants (decided); `record_payment` needs server-side approval; spoken confirmation never sufficient; prohibited list confirmed; history and memory off by default, 30 and 180 days; external processing only in minimised, classified form after notice (approver and terms open).

## 4. Known limitations of the scope baseline

PD-01 approved roadmap not supplied; PD-04 and PD-18 roles; `add_customer` control level (VF-04); numeric targets PD-12 and PD-13; knowledge sources PD-14.

## 5. Scope change rule

A scope change is an ARCHITECTURAL CHANGE or BREAKING CHANGE under `10` and needs owner approval.
