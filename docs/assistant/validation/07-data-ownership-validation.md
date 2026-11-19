# 07 Data Ownership Validation

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

| Check                                                        | Result               | Evidence                                                                                                              | Finding               |
| ------------------------------------------------------------ | -------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Business modules remain authoritative owners                 | PASS                 | `contracts/02` section 1 lists 16 owner schemas; no assistant contract (ADC-01 to ADC-14) is a business entity        | none                  |
| Assistant memory is not authoritative business data          | PASS                 | SEC-MEM-02, ADC-06 semantics, `contracts/01` principle 4                                                              | none                  |
| Conversational information cannot overwrite business records | PASS                 | Writes only through owner endpoints (SEC-ACT-06); memory never supplies figures (SEC-MEM-02); drafts only for Class B | none                  |
| Tenant data cannot leak across tenants                       | PASS (design)        | SEC-TEN-01 to SEC-TEN-08, ADR-AR-14, forced RLS [V `0001`]; isolation tests ST-04 to ST-07 not yet run                | none                  |
| Derived information distinguishable from original records    | FINDING              | `contracts/01` defines authority classes but no data contract carries the field                                       | VF-23                 |
| Branch-level restrictions in data contracts                  | FINDING              | only ADC-14 has a branch field; others state tenant scope only                                                        | VF-23                 |
| Entity ownership single                                      | FINDING              | multi-owner data contracts: ADC-01, ADC-03, ADC-04, ADC-09, ADC-13                                                    | VF-07                 |
| Relationship consistency                                     | FINDING              | `ai.approval` requires a recommendation id; chat proposals have none                                                  | VF-02                 |
| Required versus optional fields defined                      | PASS                 | every contract in `contracts/03` lists both                                                                           | none                  |
| Retention and lifecycle defined                              | PASS with open items | 30 and 180 days decided for history and memory; audit retention open (SI-04)                                          | SI-04 cross-reference |
| Conversation state ownership                                 | PASS                 | ADC-01 to ADC-03: session by MOD-001 or MOD-006, conversation by MOD-012                                              | VF-07 (split owners)  |
| Memory ownership                                             | PASS                 | ADC-06 owner MOD-012, per person                                                                                      | none                  |

## Ownership map (data contract to owner, parsed from `contracts/03`)

| Contract | Owner text                                           |
| -------- | ---------------------------------------------------- |
| ADC-01   | MOD-001 (client state), MOD-006 (server reference)   |
| ADC-02   | MOD-012                                              |
| ADC-03   | MOD-001 (wire), MOD-012 (stored)                     |
| ADC-04   | MOD-005 (hints), MOD-004 (facts), MOD-006 (assembly) |
| ADC-05   | MOD-018                                              |
| ADC-06   | MOD-012                                              |
| ADC-07   | MOD-008                                              |
| ADC-08   | MOD-009                                              |
| ADC-09   | MOD-009, MOD-015                                     |
| ADC-10   | MOD-010                                              |
| ADC-11   | MOD-016                                              |
| ADC-12   | MOD-011                                              |
| ADC-13   | MOD-016, MOD-017, MOD-007                            |
| ADC-14   | MOD-014                                              |
