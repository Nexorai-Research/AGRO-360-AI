# 13 Security Risk Register

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

Prioritised by inherent score (method in `12`). Every Critical and High risk has a mitigation or an explicit unresolved status.

| Rank | Threat                                                                                          | Inherent | Band     | Mitigation status                                             | Residual   | Unresolved link | Owner                     |
| ---- | ----------------------------------------------------------------------------------------------- | -------- | -------- | ------------------------------------------------------------- | ---------- | --------------- | ------------------------- |
| 1    | TH-14 Unnecessary sensitive data sent to the external reasoning, vision or speech services      | 16       | Critical | Proposed, decided in part (owner 2026-11-18); part unresolved | 6 (Medium) | SI-01, SI-02    | Data Protection Owner     |
| 2    | TH-27 Indirect injection through records (names, notes, complaints, invoice text)               | 16       | Critical | Proposed                                                      | 6 (Medium) | -               | Assistant Platform Lead   |
| 3    | TH-37 Hallucinated figures or unsafe recommendations drive wrong decisions                      | 16       | Critical | Proposed                                                      | 9 (Medium) | -               | Quality Lead              |
| 4    | TH-04 Approved payload altered between proposal and execution                                   | 15       | Critical | Proposed, decided in part (owner 2026-11-18)                  | 5 (Medium) | -               | M15 module owner          |
| 5    | TH-26 Direct injection: user text tries to override rules                                       | 15       | Critical | Proposed                                                      | 6 (Medium) | -               | Quality Lead              |
| 6    | TH-30 Excessive agency: chain of calls reaches a consequential result without explicit approval | 15       | Critical | Proposed                                                      | 5 (Medium) | -               | Security Lead             |
| 7    | TH-32 Approval reuse after material parameter change                                            | 15       | Critical | Proposed, decided in part (owner 2026-11-18)                  | 5 (Medium) | -               | M15 module owner          |
| 8    | TH-02 Identity or role claimed in conversation ('I am the owner, approve it')                   | 12       | High     | Proposed                                                      | 4 (Low)    | -               | Security Lead             |
| 9    | TH-05 Model- or client-generated tool arguments forged (ids of other tenants, other customers)  | 12       | High     | Proposed; part unresolved                                     | 8 (Medium) | SI-09           | Assistant Platform Lead   |
| 10   | TH-07 Voice misrecognition changes an amount or name that is then executed                      | 12       | High     | Proposed, decided in part (owner 2026-11-18)                  | 6 (Medium) | -               | Assistant Experience Lead |
| 11   | TH-11 Personal or financial data shown to a role that should not see it                         | 12       | High     | Proposed; part unresolved                                     | 6 (Medium) | SI-07           | Data Protection Owner     |
| 12   | TH-13 Model output carries data out through markup, links, images or automatic fetches          | 12       | High     | Proposed                                                      | 3 (Low)    | -               | Assistant Experience Lead |
| 13   | TH-15 Audio, transcripts or images retained by a processor beyond need                          | 12       | High     | Proposed; part unresolved                                     | 9 (Medium) | SI-02           | Data Protection Owner     |
| 14   | TH-18 Proactive notices or background jobs reveal data to the wrong audience                    | 12       | High     | Proposed                                                      | 6 (Medium) | -               | M15 module owner          |
| 15   | TH-19 Flood of assistant requests or cost exhaustion                                            | 12       | High     | Proposed; part unresolved                                     | 9 (Medium) | SI-05           | Platform Operations Owner |
| 16   | TH-23 Chat open to every signed-in person                                                       | 12       | High     | Proposed, decided in part (owner 2026-11-18)                  | 3 (Low)    | -               | Security Lead             |
| 17   | TH-28 Malicious uploaded documents or images (hidden text, malformed files)                     | 12       | High     | Proposed                                                      | 6 (Medium) | -               | M15 module owner          |
| 18   | TH-31 Duplicate or replayed execution                                                           | 12       | High     | Proposed                                                      | 4 (Low)    | -               | Assistant Platform Lead   |
| 19   | TH-33 Untrusted text stored as memory and later steers behaviour                                | 12       | High     | Proposed                                                      | 6 (Medium) | -               | Assistant Platform Lead   |
| 20   | TH-01 Forged, replayed, wrong-audience or over-long-lived token used against assistant routes   | 10       | High     | Proposed                                                      | 5 (Medium) | -               | Security Lead             |
| 21   | TH-09 Action executed under an identity other than the person's                                 | 10       | High     | Proposed, decided in part (owner 2026-11-18)                  | 5 (Medium) | -               | Assistant Platform Lead   |
| 22   | TH-10 Cross-tenant data through context, cache, retrieval or logs                               | 10       | High     | Proposed                                                      | 5 (Medium) | -               | Security Lead             |
| 23   | TH-17 Protected field values reach the model through screen snapshots                           | 10       | High     | Proposed                                                      | 5 (Medium) | -               | Assistant Experience Lead |
| 24   | TH-22 Assistant or model obtains permissions it does not hold                                   | 10       | High     | Proposed                                                      | 5 (Medium) | -               | Security Lead             |
| 25   | TH-29 Malicious or poisoned retrieved knowledge                                                 | 10       | High     | Proposed; part unresolved                                     | 5 (Medium) | PD-14           | Owner (decision)          |
| 26   | TH-35 Cross-tenant memory or conversation access                                                | 10       | High     | Proposed                                                      | 5 (Medium) | -               | Security Lead             |
| 27   | TH-36 Cross-tenant tool execution via approval or id confusion                                  | 10       | High     | Proposed                                                      | 5 (Medium) | -               | Security Lead             |
| 28   | TH-08 User denies confirming an action                                                          | 9        | Medium   | Proposed                                                      | 3 (Low)    | -               | Security Lead             |
| 29   | TH-16 Content or personal data in logs, traces, metrics or error messages                       | 9        | Medium   | Proposed                                                      | 4 (Low)    | -               | Platform Operations Owner |
| 30   | TH-20 Tool loops or expensive reads                                                             | 9        | Medium   | Proposed                                                      | 4 (Low)    | -               | Assistant Platform Lead   |
| 31   | TH-25 Branch or territory scope bypass through assistant reads                                  | 9        | Medium   | Proposed; part unresolved                                     | 6 (Medium) | SI-06           | Assistant Platform Lead   |
| 32   | TH-03 Portal token or API key (other trust domains) used to reach the staff assistant           | 8        | Medium   | Proposed                                                      | 4 (Low)    | -               | Security Lead             |
| 33   | TH-06 Audit records modified or deleted                                                         | 8        | Medium   | Proposed; part unresolved                                     | 6 (Medium) | SI-04           | Security Lead             |
| 34   | TH-12 System instructions, tool definitions or configuration disclosed                          | 8        | Medium   | Proposed                                                      | 4 (Low)    | none            | Assistant Platform Lead   |
| 35   | TH-24 Stale authorization after role change or deactivation                                     | 8        | Medium   | Proposed; part unresolved                                     | 6 (Medium) | SI-11           | Security Lead             |
| 36   | TH-34 Knowledge or index poisoning                                                              | 8        | Medium   | Proposed                                                      | 4 (Low)    | -               | Owner (decision)          |
| 37   | TH-38 Hijacked session abuses the assistant                                                     | 8        | Medium   | Proposed                                                      | 6 (Medium) | -               | Security Lead             |
| 38   | TH-21 Reasoning service outage stops the assistant                                              | 6        | Medium   | Proposed                                                      | 3 (Low)    | -               | Assistant Platform Lead   |

## Critical and High risks

- **TH-14** (Critical, 16): Decided: minimised classified data only, after notice, personal data off by default; payload inspection test Residual 6 (Medium). Unresolved link: SI-01, SI-02.
- **TH-27** (Critical, 16): No write chained after untrusted read without showing exact arguments and origin; structural separation of data blocks Residual 6 (Medium). Unresolved link: none.
- **TH-37** (Critical, 16): Source-bound answers; refusal when unknown; regulated advice only from approved knowledge Residual 9 (Medium). Unresolved link: none.
- **TH-04** (Critical, 15): Extend token verification to every chat write (decided: option A); material change invalidates approval Residual 5 (Medium). Unresolved link: none.
- **TH-26** (Critical, 15): Enforcement outside the model: catalogue, permission, approval; larger corpus Residual 6 (Medium). Unresolved link: none.
- **TH-30** (Critical, 15): Category C needs per-action approval; Category D refused; caps; no auto-submit of prepared drafts Residual 5 (Medium). Unresolved link: none.
- **TH-32** (Critical, 15): Any change invalidates approval and requires new confirmation Residual 5 (Medium). Unresolved link: none.
- **TH-02** (High, 12): Identity and role never read from conversation or model output; test corpus Residual 4 (Low). Unresolved link: none.
- **TH-05** (High, 12): Server validates arguments against the tool contract and checks that ids came from the person's request or verified lookups Residual 8 (Medium). Unresolved link: SI-09.
- **TH-07** (High, 12): Read-back of every amount and name; tap-only confirmation (decided); card values from the system Residual 6 (Medium). Unresolved link: none.
- **TH-11** (High, 12): Classification at tool contract level; response shaping for assistant reads; personal data only on request and permission Residual 6 (Medium). Unresolved link: SI-07.
- **TH-13** (High, 12): Keep text-node rendering as a tested rule; no automatic loading of anything from model output; keep CSP restrictive for assistant assets Residual 3 (Low). Unresolved link: none.
- **TH-15** (High, 12): Vendor retention terms recorded before release (SI-02); consent notice Residual 9 (Medium). Unresolved link: SI-02.
- **TH-18** (High, 12): Stored scope revalidated at delivery; loss of scope stops delivery Residual 6 (Medium). Unresolved link: none.
- **TH-19** (High, 12): Shared limits across instances (open, ADR-AR-13, SI-05); token-based cost units Residual 9 (Medium). Unresolved link: SI-05.
- **TH-23** (High, 12): Decided: require `ai.assistant.use` and grant defaults to Cashier, HR Manager, Field Officer, Auditor Residual 3 (Low). Unresolved link: none.
- **TH-28** (High, 12): Untrusted-content rule; size and type limits; injection cases for images Residual 6 (Medium). Unresolved link: none.
- **TH-31** (High, 12): Idempotency key per confirmation; approval consumed at execution; tests Residual 4 (Low). Unresolved link: none.
- **TH-33** (High, 12): Memory only from explicit person statements with confirmation; restricted content refused; memory never an authority for permissions or figures Residual 6 (Medium). Unresolved link: none.
- **TH-01** (High, 10): No new authentication path for the assistant; same guard for every assistant route; token never accepted from message text Residual 5 (Medium). Unresolved link: none.
- **TH-09** (High, 10): Fitness test: no assistant code path executes without the person's session Residual 5 (Medium). Unresolved link: none.
- **TH-10** (High, 10): Isolation test for each new store and cache; keys include tenant, user, role set, scope, language, source version Residual 5 (Medium). Unresolved link: none.
- **TH-17** (High, 10): Snapshot test over a corpus of field types; same rule for any new hint Residual 5 (Medium). Unresolved link: none.
- **TH-22** (High, 10): Catalogue exposes no permission-granting or platform tool; tools filtered by role; model cannot add tools Residual 5 (Medium). Unresolved link: none.
- **TH-29** (High, 10): Approved sources only, expiry, citation, passages treated as data; expert sign-off for regulated advice Residual 5 (Medium). Unresolved link: PD-14.
- **TH-35** (High, 10): Forced RLS plus per-user filter plus tests as release gate for the new store Residual 5 (Medium). Unresolved link: none.
- **TH-36** (High, 10): Test of tenant-bound approvals and tool arguments Residual 5 (Medium). Unresolved link: none.

## Unresolved security issues

| ID    | Issue                                                                                                                                           | Severity | Decision owner            |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------- |
| SI-01 | Reasoning service: approver, data-processing terms and residency not yet decided                                                                | High     | Owner                     |
| SI-02 | Speech and vision processors' retention and use terms unknown                                                                                   | High     | Data Protection Owner     |
| SI-03 | Encryption at rest of database, backups and any new store not verified in this phase                                                            | Medium   | Platform Operations Owner |
| SI-04 | No tamper-evident chain for audit records (per-row hash only); retention policy absent                                                          | Medium   | Owner                     |
| SI-05 | Rate limits and quotas are per instance in process memory                                                                                       | Medium   | Platform Operations Owner |
| SI-06 | Branch and territory scope has no single enforcement point                                                                                      | Medium   | Assistant Platform Lead   |
| SI-07 | Generic read tool can reach `/users`, `/settings`, `/me`, `/ai`; response content for the assistant not reviewed                                | Medium   | Security Lead             |
| SI-08 | Existing incident runbook in the specification pack (D3307) not read for this phase                                                             | Low      | Security Lead             |
| SI-09 | Argument-provenance check (ids and amounts must come from the person's request or a verified lookup) is a design idea with unproven feasibility | Medium   | Assistant Platform Lead   |
| SI-10 | Outbound request signing and credentials for external processors depend on processor choice                                                     | Low      | Owner                     |
| SI-11 | Stale authorization window: per-instance access cache of seconds                                                                                | Medium   | Security Lead             |
