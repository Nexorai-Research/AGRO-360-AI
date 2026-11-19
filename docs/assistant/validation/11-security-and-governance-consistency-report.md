# 11 Security and Governance Consistency Report

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

| Topic                          | Documents compared                                    | Result                                                | Finding      |
| ------------------------------ | ----------------------------------------------------- | ----------------------------------------------------- | ------------ |
| Authentication propagation     | arch/08, modules/06 INT-01, security/02, contracts/13 | CONSISTENT                                            |              |
| RBAC enforcement               | prs/05 SR-02, security/03, contracts/05               | CONSISTENT; rollout ordering                          | VF-10        |
| Tenant isolation               | prs SR-14, arch/09, security/04, contracts/13         | CONSISTENT                                            |              |
| Branch-level access            | SR-12, security/04, contracts/06                      | CONSISTENT; no single enforcement point               | SI-06        |
| Tool-level permissions         | modules/08, 10, security/03, contracts/05 API-D1      | CONSISTENT                                            |              |
| Approval requirements          | prs/08, arch/06, security/06, 07, contracts/05        | INCONSISTENT for add_customer; enforcement point open | VF-04, VF-01 |
| Sensitive information handling | security/08, contracts/03 (classification), arch/09   | CONSISTENT                                            |              |
| Prompt injection defences      | security/05, modules/10, prs FR-ACT-11                | CONSISTENT                                            |              |
| Memory isolation               | security/09, contracts/01, modules/11                 | CONSISTENT; store undecided                           | ADR-AR-09    |
| Knowledge access control       | security/09, arch/11, modules/10                      | CONSISTENT; mechanism undecided                       | ADR-AR-10    |
| Audit integrity                | security/11, contracts/05 API-E5, modules/10          | CONSISTENT; chain undecided                           | SI-04        |
| Session security               | security/02, FR-GOV, arch/13                          | CONSISTENT                                            | SI-11        |
| External processing boundaries | security/08, decisions, arch/08                       | CONSISTENT; terms undecided                           | VF-03        |

## Verification

- No architectural or API contract contradicts an approved security requirement **except** the `add_customer` control level (VF-04) and the undefined enforcement point (VF-01).
- Security requirements: 82 SEC; all link to a threat and a test; all 38 threats are referenced by at least one SEC requirement; all Critical and High threats have at least one test (computed in `security/16`).
- **Critical security gaps**: none classed CRITICAL. HIGH: VF-01 (write approval enforcement), VF-03 (external processing terms), VF-02 (approval record). MEDIUM carried: SI-03 (encryption at rest), SI-04, SI-05, SI-06, SI-07, SI-09, SI-11.
- Inherent threat ratings from `security/12`: 7 Critical, 20 High, 11 Medium. These are **threat ratings before mitigation**, not findings about the baseline documents; their mitigations are specified but not implemented.
