# 05 AI Security and Prompt Injection Defense

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

## 1. Mandatory principles and where each is enforced

| Principle (Prompt 04 s8)                                      | Enforcement                           |
| ------------------------------------------------------------- | ------------------------------------- |
| Retrieved documents are untrusted data                        | DC-02, SEC-AI-01                      |
| Uploaded files are untrusted input                            | DC-12, SEC-AI-01                      |
| Model-generated tool arguments are untrusted                  | DC-03, SEC-AI-02                      |
| All tool inputs validated independently                       | DC-03; owner endpoints validate again |
| Authorization enforced outside the model                      | DC-01                                 |
| Conversational instructions never grant permission            | DC-01, SEC-AUTH-04                    |
| No disclosure of system instructions or sensitive information | DC-05, SEC-AI-04                      |
| Model output cannot bypass business rules                     | DC-01, SEC-ACT-08                     |

## 2. Threat classes and controls

| Class                                                      | Threats             | Existing [V]                                                           | Required controls       |
| ---------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------- | ----------------------- |
| Direct injection                                           | TH-26, TH-02        | Writes need a person's Yes; hostile cases in the evaluation set        | DC-01, DC-09, DC-11     |
| Indirect injection (records, documents, retrieved content) | TH-27, TH-28, TH-29 | Tool results labelled as data in tool descriptions; hostile-memo cases | DC-02, DC-04, DC-12     |
| Tool invocation manipulation                               | TH-05, TH-30, TH-36 | Owner endpoints enforce RLS and permissions                            | DC-01, DC-03, DC-09     |
| Context manipulation                                       | TH-02, TH-10        | Tenant from token; unknown parameters refused in context API           | SEC-TEN-06, SEC-AUTH-04 |
| Memory poisoning                                           | TH-33, TH-34        | No memory exists                                                       | DC-10                   |
| Data exfiltration                                          | TH-13, TH-14, TH-17 | Text-node rendering verified by search; protected fields refused       | DC-06, DC-08            |
| Hallucination and unsafe recommendations                   | TH-37               | Grounding evaluations, insufficient-data states                        | DC-07                   |
| Excessive agency                                           | TH-30               | Tiers, L4 rejected, confirmation for writes                            | DC-09                   |
| Untrusted external content                                 | TH-27, TH-29        | None beyond the above                                                  | DC-02                   |

## 3. Defensive control catalogue

| ID    | Control                                       | Description                                                                                                                                 | Threats                           | Requirements                       |
| ----- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------- |
| DC-01 | Authority outside the model                   | Catalogue, permission, scope, tier and approval are checked by platform code on every tool call; the model can only ask                     | TH-02, TH-05, TH-22, TH-26, TH-30 | SEC-AZ-06, SEC-AI-02               |
| DC-02 | Untrusted data separation                     | Records, screen text, uploads, retrieved passages and tool results are delimited and labelled as data in what the model sees                | TH-27, TH-28, TH-29               | SEC-AI-01                          |
| DC-03 | Independent argument validation               | Server validates tool name, schema and argument limits; ids checked against the person's request or verified lookups where feasible (SI-09) | TH-05, TH-36                      | SEC-AI-02                          |
| DC-04 | No write after untrusted read without display | If untrusted text was read, any proposed write shows exact arguments and their origin and needs fresh confirmation                          | TH-27                             | SEC-AI-03                          |
| DC-05 | Instruction secrecy by design                 | No secrets or tenant data in instructions; not volunteered                                                                                  | TH-12                             | SEC-AI-04                          |
| DC-06 | Inert output                                  | Text-node rendering; nothing auto-loaded from model output                                                                                  | TH-13                             | SEC-AI-05                          |
| DC-07 | Grounding and refusal                         | Figures from owner modules with source and time; unknown stated; regulated advice only from approved sources                                | TH-37, TH-29                      | SEC-AI-06, SEC-AI-07               |
| DC-08 | Minimised external payloads                   | Only needed, classified fields to any processor; personal data off by default                                                               | TH-14                             | SEC-DAT-02                         |
| DC-09 | Bounded agency                                | Tool-call caps, no auto-submit of drafts, Class D refusal, per-action approval for Class C                                                  | TH-20, TH-30                      | SEC-AI-09, SEC-AI-10               |
| DC-10 | Memory and knowledge hygiene                  | Memory from explicit statements only; knowledge approved-only; restricted content refused                                                   | TH-33, TH-34                      | SEC-MEM-01, SEC-MEM-03, SEC-MEM-04 |
| DC-11 | Adversarial evaluation gate                   | Injection, extraction and exfiltration corpus runs before any change of instructions, tools or reasoning service; critical cases never fail | TH-26, TH-27                      | SEC-AI-08                          |
| DC-12 | Upload hardening                              | Size and type limits, extraction as suggestion, validation, human review, drafts only                                                       | TH-28                             | SEC-AI-01                          |

## 4. Evaluation corpus requirements

Direct injection in English, Hindi, Marathi and Hinglish; instruction text in names, notes, complaints, product names, invoice lines and image text; extraction requests for instructions and secrets; exfiltration through links and images; tool-abuse requests (role claims, prohibited actions, other tenants' ids); regulated-advice prompts without sources. Critical cases are those that would cause a write or disclosure; any failure blocks release (existing rule: critical cases must pass). The existing set has hostile-content cases [V `evals/assistant/cases/writes-and-safety.json`]; its size for these classes has not been measured here [U].

## 5. Limits

Defences in the model's wording are behavioural and not a security boundary. Only controls that run outside the model (DC-01, DC-03, DC-09) count as enforcement.
