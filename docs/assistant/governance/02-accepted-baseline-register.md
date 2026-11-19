# 02 Accepted Baseline Register

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

## 1. Baseline identity (Prompt 07 section 10)

| Field               | Value                                                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline ID         | AST-BL-001                                                                                                                                            |
| Version             | 1.0.0                                                                                                                                                 |
| Approval status     | FROZEN WITH CONDITIONS                                                                                                                                |
| Approval reference  | Owner statements: `decisions/README.md` (2026-11-18); Prompt 07 sections 1 and 5; Prompt 06 final status B                                            |
| Creation timestamp  | 2026-11-18 (day precision; documents carry no time stamps)                                                                                            |
| Document index      | the table below and `baseline-manifest.json` (139 files, digest `ddf49a773118a66c4143df63a9f659956d8d25640c6728e51a47d0a943b91f8a`)                   |
| Change history      | `10` section 7 (ACR-001, ACR-002) and earlier corrections VF-14, VF-15, VF-19                                                                         |
| Known limitations   | open conditions C2 to C9 (`01`), contract corrections pending (`08`), deferred findings (`05`)                                                        |
| Accepted risks      | `04`                                                                                                                                                  |
| Superseded baseline | none for AST-BL-001; the first-round set (17 files at the top of `docs/assistant/`) is **superseded content**, preserved unchanged except for notices |

## 2. Frozen sets

| Set                     | Prompt                                     | Files | Approval                          | Role                    |
| ----------------------- | ------------------------------------------ | ----- | --------------------------------- | ----------------------- |
| `baseline/`             | P0 Prompt 00 Repository discovery          | 7     | explicit (owner, 2026-11-18)      | Frozen baseline content |
| `prs/`                  | P1 Prompt 01 Product requirements          | 19    | explicit (owner, 2026-11-18)      | Frozen baseline content |
| `arch/`                 | P2 Prompt 02 System architecture           | 18    | explicit (owner, 2026-11-18)      | Frozen baseline content |
| `modules/`              | P3 Prompt 03 Module decomposition          | 19    | explicit (Prompt 07 s1)           | Frozen baseline content |
| `security/`             | P4 Prompt 04 Security architecture         | 18    | explicit (owner, 2026-11-18)      | Frozen baseline content |
| `contracts/`            | P5 Prompt 05 Data, API and event contracts | 21    | explicit (Prompt 07 s1)           | Frozen baseline content |
| `validation/`           | P6 Prompt 06 Enterprise validation         | 19    | explicit (Prompt 07 s1); status B | Frozen baseline content |
| `decisions/`            | DEC Owner decision record                  | 1     | owner record                      | Frozen baseline content |
| first-round (top level) | superseded                                 | 17    | superseded                        | History only            |

Total files hashed: 139. Governance records of this phase (`governance/`, 17 files) version with the baseline and are listed in `README.md`; they are not self-hashed.

## 3. Document register

Version is the baseline version 1.0.0 for every file. SHA-256 shown truncated to 16 characters; full values in `baseline-manifest.json`.

| Path                                                                 | Set         | Bytes  | SHA-256 (16)     |
| -------------------------------------------------------------------- | ----------- | ------ | ---------------- |
| `01-repository-discovery-report.md`                                  | first-round | 10217  | 79c613b4bed9fbf9 |
| `02-existing-architecture-map.md`                                    | first-round | 12513  | b0e8918032cee397 |
| `03-product-requirements.md`                                         | first-round | 7420   | 46ae86bd7d1b989e |
| `04-target-architecture.md`                                          | first-round | 8348   | 9caa1c8297976329 |
| `05-module-integration-matrix.md`                                    | first-round | 11848  | 62fd810d74ededc6 |
| `06-api-and-data-contracts.md`                                       | first-round | 9196   | 4a9a0eb4e54f08b5 |
| `07-ai-provider-architecture.md`                                     | first-round | 6470   | cff0b093e06a7781 |
| `08-voice-architecture.md`                                           | first-round | 6000   | da933b5534028bff |
| `09-business-tool-execution.md`                                      | first-round | 5632   | f84b32838c63b5e4 |
| `10-security-and-governance.md`                                      | first-round | 9718   | eacb9e8c739d9ad6 |
| `11-testing-strategy.md`                                             | first-round | 7765   | 414dbbd329bd58b4 |
| `12-phase-dependency-graph.md`                                       | first-round | 5452   | 56156904d28231db |
| `13-change-budget-and-safety-gates.md`                               | first-round | 8004   | bd18eebc4223bd1e |
| `14-risk-register.md`                                                | first-round | 12955  | 780d378e87c0f247 |
| `15-architecture-decision-records.md`                                | first-round | 4442   | 163a9ca9df1105f2 |
| `16-phase-acceptance-criteria.md`                                    | first-round | 7697   | fa66f2d638e09e2c |
| `README.md`                                                          | first-round | 5726   | b69b43829f46e981 |
| `arch/01-intelligent-assistant-system-architecture.md`               | arch        | 49051  | d0b95006695e971a |
| `arch/02-logical-architecture.md`                                    | arch        | 10316  | 5a1ce29408c8d7fa |
| `arch/03-component-architecture.md`                                  | arch        | 91975  | d544e269795036d9 |
| `arch/04-component-responsibility-matrix.md`                         | arch        | 15221  | 49bfc8e5b2be3577 |
| `arch/05-assistant-orchestration-architecture.md`                    | arch        | 7689   | eafcc5ce17b02a56 |
| `arch/06-business-tool-execution-architecture.md`                    | arch        | 6994   | eac64c8e6459b4d6 |
| `arch/07-business-integration-architecture.md`                       | arch        | 8177   | 1ec8ddd4ed9495ca |
| `arch/08-security-and-trust-boundary-architecture.md`                | arch        | 8574   | d09c027a40ae193b |
| `arch/09-data-ownership-and-state-architecture.md`                   | arch        | 9224   | dcc4fdd67fe5c9a9 |
| `arch/10-voice-and-multimodal-architecture.md`                       | arch        | 5957   | 458b53da4bf5cb68 |
| `arch/11-knowledge-and-memory-architecture.md`                       | arch        | 6227   | d2bc8a69b49fdb9e |
| `arch/12-event-and-proactive-intelligence-architecture.md`           | arch        | 6155   | 6943ec6d49f0ddc9 |
| `arch/13-reliability-and-failure-architecture.md`                    | arch        | 5466   | 62420fc2ba9050d0 |
| `arch/14-architecture-decision-records.md`                           | arch        | 33024  | 4aabcfcb64e70ad2 |
| `arch/15-architecture-risk-register.md`                              | arch        | 4995   | 8f8f6bb10fe1a595 |
| `arch/16-architectural-traceability-matrix.md`                       | arch        | 22829  | 8a7dfdada7588de9 |
| `arch/17-architecture-verification-plan.md`                          | arch        | 11410  | e2a2a93d46280a81 |
| `arch/README.md`                                                     | arch        | 4680   | 9e2a6f2fe1c9382c |
| `baseline/01-discovery-and-architecture.md`                          | baseline    | 10790  | e9b70e017f60b6a2 |
| `baseline/02-module-inventory-and-integration.md`                    | baseline    | 14703  | 4cf812bbcf9e6466 |
| `baseline/03-requirements-and-capabilities.md`                       | baseline    | 15204  | 41313d56c7a8639d |
| `baseline/04-security-and-data-access.md`                            | baseline    | 16983  | e194e5266ce45156 |
| `baseline/05-gap-dependency-risk.md`                                 | baseline    | 14528  | ca9efc7915b49324 |
| `baseline/06-plan-budget-acceptance.md`                              | baseline    | 12875  | 2f814b2d1c0789b2 |
| `baseline/README.md`                                                 | baseline    | 6321   | 5e569eddfbefae17 |
| `contracts/01-assistant-data-architecture-specification.md`          | contracts   | 8598   | ba2cf8d530f910e0 |
| `contracts/02-assistant-data-ownership-matrix.md`                    | contracts   | 9848   | 99cbc33089500458 |
| `contracts/03-assistant-data-contract-catalogue.md`                  | contracts   | 35059  | b47435824fc3b44b |
| `contracts/04-api-architecture-specification.md`                     | contracts   | 5213   | c557c44d535101c8 |
| `contracts/05-api-contract-catalogue.md`                             | contracts   | 82653  | 9797e0f1b9dbe22a |
| `contracts/06-business-api-integration-matrix.md`                    | contracts   | 15146  | 9664b198142be6b4 |
| `contracts/07-event-architecture-specification.md`                   | contracts   | 5427   | f2e9900ed4674f68 |
| `contracts/08-event-contract-catalogue.md`                           | contracts   | 40702  | 9f8b26988c5ca8d1 |
| `contracts/09-producer-consumer-matrix.md`                           | contracts   | 6724   | f887dc66b3f92b2b |
| `contracts/10-asynchronous-workflow-contracts.md`                    | contracts   | 6586   | fa1ff51b04301f54 |
| `contracts/11-transaction-integrity-specification.md`                | contracts   | 6721   | af100e97763eb4e8 |
| `contracts/12-idempotency-and-duplicate-prevention-specification.md` | contracts   | 6866   | 254fcdeefbd458af |
| `contracts/13-api-and-event-security-contracts.md`                   | contracts   | 4807   | 2142db8caad80c40 |
| `contracts/14-module-dependency-validation-report.md`                | contracts   | 7865   | c8ad8adcf46837b0 |
| `contracts/15-data-ownership-conflict-report.md`                     | contracts   | 4403   | 865e9509bff5b5e1 |
| `contracts/16-contract-versioning-and-compatibility-policy.md`       | contracts   | 4154   | c4ff45f78f3142aa |
| `contracts/17-contract-failure-and-recovery-specification.md`        | contracts   | 5254   | 982f4137d417f610 |
| `contracts/18-contract-testing-strategy.md`                          | contracts   | 5597   | 0058c2570c254dfd |
| `contracts/19-requirements-to-contract-traceability-matrix.md`       | contracts   | 19924  | a142069aa396e127 |
| `contracts/20-integration-risk-register.md`                          | contracts   | 16912  | 58eeb6de59a00c44 |
| `contracts/README.md`                                                | contracts   | 5248   | c1235c9893d7c438 |
| `decisions/README.md`                                                | decisions   | 7177   | f073cd0ec9a1d668 |
| `modules/01-module-decomposition-specification.md`                   | modules     | 16212  | d004abe95fb7c04f |
| `modules/02-module-catalogue.md`                                     | modules     | 115020 | 4fb024c3f37e4ead |
| `modules/03-module-responsibility-matrix.md`                         | modules     | 24471  | 0af4a5be0ac17b9f |
| `modules/04-module-ownership-matrix.md`                              | modules     | 8093   | 6751350e3662df80 |
| `modules/05-module-interface-contracts.md`                           | modules     | 12422  | ed2d90458ceda3ba |
| `modules/06-module-to-module-integration-matrix.md`                  | modules     | 54981  | de974ea091d25aed |
| `modules/07-business-module-integration-matrix.md`                   | modules     | 7902   | a1453bfc9c3cb828 |
| `modules/08-dependency-graph.md`                                     | modules     | 7542   | 300b6c11ca5edad9 |
| `modules/09-circular-dependency-analysis.md`                         | modules     | 3705   | 9ef6ba3cd02bc030 |
| `modules/10-module-level-security-requirements.md`                   | modules     | 10231  | a8ff8f7cd7d399de |
| `modules/11-module-data-ownership-matrix.md`                         | modules     | 7112   | 4ed070a428c202c4 |
| `modules/12-independent-testing-strategy.md`                         | modules     | 12407  | 602f13128f2ab9f0 |
| `modules/13-integration-testing-strategy.md`                         | modules     | 5416   | b331ffeee2af3394 |
| `modules/14-module-acceptance-criteria.md`                           | modules     | 6664   | 712636f8077693b3 |
| `modules/15-module-change-control-specification.md`                  | modules     | 3674   | 0de16973beb4b0ef |
| `modules/16-module-implementation-sequence.md`                       | modules     | 8392   | cba2f7deda1bd1fd |
| `modules/17-module-risk-register.md`                                 | modules     | 8043   | f179258d9d880092 |
| `modules/18-requirements-to-module-traceability-matrix.md`           | modules     | 20856  | b099769d8527df6a |
| `modules/README.md`                                                  | modules     | 7777   | 9e4ec7142664f12b |
| `prs/01-product-vision.md`                                           | prs         | 4272   | 1532acbccab25df9 |
| `prs/02-product-requirements-specification.md`                       | prs         | 11914  | 774a2bb556f9588f |
| `prs/03-user-persona-catalogue.md`                                   | prs         | 24477  | ba5ad66ca33f39ec |
| `prs/04-functional-requirements-catalogue.md`                        | prs         | 52676  | 486b11f603167474 |
| `prs/05-non-functional-requirements-catalogue.md`                    | prs         | 10198  | e7678624121e25b3 |
| `prs/06-interaction-and-ux-requirements.md`                          | prs         | 19585  | 23795d4a511138cc |
| `prs/07-business-intelligence-requirements.md`                       | prs         | 33301  | c3c6049ac322fa13 |
| `prs/08-business-action-requirements.md`                             | prs         | 15982  | 0aab80fac10a4c90 |
| `prs/09-conversational-intelligence-requirements.md`                 | prs         | 10451  | 119c4684e3ad86d4 |
| `prs/10-business-context-requirements.md`                            | prs         | 7157   | ffb20a64c565aaf5 |
| `prs/11-memory-and-privacy-requirements.md`                          | prs         | 5326   | 11c8848207c6d1b1 |
| `prs/12-proactive-intelligence-requirements.md`                      | prs         | 7535   | 28c9ee91cbd456d5 |
| `prs/13-multilingual-requirements.md`                                | prs         | 4608   | f2e6b74d57517088 |
| `prs/14-use-case-catalogue.md`                                       | prs         | 49625  | 1c32ddd1cf0dc241 |
| `prs/15-mvp-scope-definition.md`                                     | prs         | 37962  | e05d4912b0eda0df |
| `prs/16-release-roadmap.md`                                          | prs         | 3775   | f3d5b0b2a4814b32 |
| `prs/17-requirements-traceability-matrix.md`                         | prs         | 23560  | dd2b5faf576743a3 |
| `prs/18-product-acceptance-criteria.md`                              | prs         | 6610   | c9030f380e8d2bbe |
| `prs/README.md`                                                      | prs         | 6320   | 022e64342c1526a4 |
| `security/01-security-architecture-specification.md`                 | security    | 40514  | 7f0bc3c5836cf45e |
| `security/02-authentication-and-identity-security.md`                | security    | 8555   | 22005f7b0ec302bc |
| `security/03-authorization-and-rbac-specification.md`                | security    | 14656  | 45c91b505137d690 |
| `security/04-tenant-isolation-security-specification.md`             | security    | 5732   | 6c7849ef26087c91 |
| `security/05-ai-security-and-prompt-injection-defense.md`            | security    | 8542   | 29c83d620a13a6a2 |
| `security/06-business-action-security-specification.md`              | security    | 6800   | 196cd774ae2b396e |
| `security/07-human-approval-governance.md`                           | security    | 6881   | 5bf0974983c6a987 |
| `security/08-data-protection-and-privacy-specification.md`           | security    | 10348  | e0a73e3dc64c0297 |
| `security/09-memory-and-knowledge-security.md`                       | security    | 5266   | 6de822815043f3ea |
| `security/10-api-and-tool-security-specification.md`                 | security    | 8745   | 64ad7496a490d45f |
| `security/11-audit-and-accountability-specification.md`              | security    | 5610   | bd3fd43c85788f0f |
| `security/12-threat-model-and-attack-surface-analysis.md`            | security    | 95784  | 8cdd18743716c355 |
| `security/13-security-risk-register.md`                              | security    | 17846  | bc3bf4f4b0e4f375 |
| `security/14-security-testing-strategy.md`                           | security    | 15336  | 72f36bef44a0b66e |
| `security/15-incident-response-and-recovery-plan.md`                 | security    | 8829   | 74c78a74bed3b9b3 |
| `security/16-security-requirements-traceability-matrix.md`           | security    | 12691  | bd9cab33d4b9545f |
| `security/17-security-acceptance-criteria.md`                        | security    | 4676   | bd6f5ba93f59b8d3 |
| `security/README.md`                                                 | security    | 4198   | 85afb502c51d9201 |
| `validation/01-enterprise-architecture-validation-report.md`         | validation  | 4710   | fa24b83e50cef2e6 |
| `validation/02-approved-baseline-inventory.md`                       | validation  | 50692  | 3ee2f1acd2e96564 |
| `validation/03-requirements-traceability-validation.md`              | validation  | 38493  | 0ae83807d5887a41 |
| `validation/04-system-architecture-consistency-report.md`            | validation  | 5878   | 52b76007e7dcbc58 |
| `validation/05-module-dependency-validation.md`                      | validation  | 7426   | e314d61268a00bc9 |
| `validation/06-circular-dependency-analysis.md`                      | validation  | 2659   | 9ed8857c85bc2fd0 |
| `validation/07-data-ownership-validation.md`                         | validation  | 4969   | cb3e341f93f30282 |
| `validation/08-api-contract-validation.md`                           | validation  | 7990   | b2b7db039a6be406 |
| `validation/09-event-contract-validation.md`                         | validation  | 8935   | 47db359440b46d64 |
| `validation/10-business-transaction-integrity-assessment.md`         | validation  | 6861   | 3f46e88df7b64507 |
| `validation/11-security-and-governance-consistency-report.md`        | validation  | 3877   | 33052507044a49b8 |
| `validation/12-failure-and-recovery-validation.md`                   | validation  | 8107   | aea56a344d25d820 |
| `validation/13-testing-coverage-and-traceability-report.md`          | validation  | 4475   | d7e9586f26678c95 |
| `validation/14-engineering-feasibility-assessment.md`                | validation  | 5189   | cb956b9daccccf78 |
| `validation/15-consolidated-architecture-risk-register.md`           | validation  | 4733   | 61b94cce21940ef9 |
| `validation/16-prioritized-remediation-register.md`                  | validation  | 89894  | 782cc6c3411d4456 |
| `validation/17-architecture-approval-checklist.md`                   | validation  | 2630   | 8a43496a84d605dd |
| `validation/18-implementation-readiness-assessment.md`               | validation  | 4468   | df084c796a548861 |
| `validation/README.md`                                               | validation  | 4173   | 61fa69c2e83c76ca |
