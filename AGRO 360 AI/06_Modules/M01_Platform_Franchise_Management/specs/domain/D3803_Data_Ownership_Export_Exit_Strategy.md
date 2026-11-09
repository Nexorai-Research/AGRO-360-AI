# D3803 — Data Ownership, Export & Exit Strategy

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored policy framework and technical design. Legal terms, retention periods and ownership wording require Legal review. Not approved. |
| Owner / reviewers | Product owner + Legal (owners); Privacy owner, Security owner, Engineering lead, Commercial owner |
| Sources | D3105, D3601, D3603, D3607, Doc 24; UC-009, 019, 405 |
| Depends on | D3105; D3601 |
| Required before | Contracts and launch |

## 1. Principles
The tenant (franchise) owns its business data; the platform processes it to provide the service. Tenants can get their data out in usable, documented formats at any time and at exit. Vendor lock-in is minimised by design. Deletion is real, scheduled and verifiable, within legal retention limits. Platform-generated telemetry and aggregates are governed separately.

## 2. Data categories
| Category | Owner | Exportable | Notes |
|---|---|---|---|
| Business records (products, documents, ledgers, stock, parties) | Tenant | Yes | Full fidelity incl. history and audit references |
| Personal data of tenant's customers/employees | Tenant (controller) / platform (processor) subject to Legal | Yes | Privacy rules (D3105) |
| Attachments and documents | Tenant | Yes | Original files with metadata index |
| Configuration (roles, series, templates, rules) | Tenant | Yes | Machine-readable |
| Audit logs relating to tenant | Tenant read access | Yes | Tamper-evidence proofs where available |
| Platform operational logs/telemetry | Platform | No (summaries on request) | Pseudonymised |
| Models/derived analytics trained on tenant data | Per contract | Outputs yes; shared models no | Decision D3803-OD-02 |
| Platform IP (software, templates, global masters) | Platform | No | |

## 3. Export capabilities
- **Self-service exports** (UC-019): per entity (CSV/Excel) and per document (PDF), report exports; audit-logged; permission-gated.
- **Full tenant export:** structured package: schema-documented CSV/JSON (or SQL dump of tenant-scoped tables) + attachments + configuration + manifest with counts, checksums and version; includes data dictionary (D2702) and mapping guide; encrypted, delivered via short-lived signed link.
- **Accounting exports:** ledger and vouchers in generic and Tally-style formats (S03).
- **Statutory archives:** invoices and registers retained/exportable for the legal period.
- **Round-trip:** export format aligned to import templates (D3704) so data can be re-imported or migrated elsewhere.
- Large exports run asynchronously; integrity verification; export requests rate-limited and reviewed for security (authorised admin, MFA).

## 4. Exit process
1. Tenant admin requests termination/export (UC-009); identity and authority verified.
2. Pre-exit checklist: outstanding invoices, open documents, period locks, integrations to disconnect, statutory records, personal-data obligations.
3. Service moves to read-only (or stays active through notice); full export generated and delivered; tenant confirms receipt/validation.
4. Retention window (contract-defined) for recovery; legal holds respected.
5. Deletion: tenant data removed from primary stores and scheduled out of backups (backups expire on schedule; documented); anonymised aggregates may remain if contractually allowed; deletion certificate issued with scope and date.
6. Close-out: billing finalised, credentials revoked, subprocessors notified as applicable.

## 5. Vendor exit (platform-side) considerations
Documented data model and API for tenants and partners; open formats; escrow/continuity options for enterprise customers (optional); infrastructure portability (containers, IaC, standard PostgreSQL, S3-compatible storage) so the platform can change cloud providers; provider adapters isolate third-party dependencies; data residency and cross-border rules documented.

## 6. Retention and deletion rules
Per D3105 schedule; legal holds suspend deletion; immutable ledgers remain until retention expiry; personal-data anonymisation where full deletion conflicts with retention law; deletion requests logged; periodic verification jobs; backup retention disclosed in contracts.

## 7. Access during dispute or non-payment
Suspension keeps read-only access and export ability for a minimum period set in contract; no deletion before notice and window; escalation path.

## 8. Controls and audit
Export and deletion actions require elevated permission and are audited; checksums and manifests prove completeness; periodic test of full export/restore into an empty environment; reports on export requests and SLAs.

## 9. Tests
Full export completeness vs database counts; import-back test into a new tenant; attachment integrity; permission and MFA enforcement; deletion verification across stores (primary, search, cache, object storage, analytics); backup expiry process; legal-hold handling; large-tenant export performance.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3803-OD-01 | Contract wording on ownership and processing roles | Legal |
| D3803-OD-02 | Derived models/analytics ownership and aggregate retention | Legal + AI lead |
| D3803-OD-03 | Retention window after exit and export SLA | Commercial + Legal |
| D3803-OD-04 | Escrow/continuity offering for enterprise | Commercial |
| D3803-OD-05 | Export formats beyond CSV/JSON/SQL | Product |

## 11. Acceptance criteria
- AC-D3803-01: A full tenant export can be imported into a fresh tenant with reconciled totals.
- AC-D3803-02: Deletion is verifiable across all stores per policy.
- AC-D3803-03: Legal and privacy reviewers record decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
