# 02 Logical Architecture

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

## 1. Layers

```
L1 User Interaction        launcher, panel, voice, avatar, confirmation, history and privacy settings
L2 Interaction Management  session, input normalising, context collection, delivery, interruption, offline fallback
L3 Orchestration           gateway, orchestrator, reasoning port
L4 Intelligence Services   conversation, business context, application awareness, knowledge, memory, multimodal, proactive, outcome
L5 Action Governance       tool catalogue, policy engine, approval, execution supervisor, audit
L6 Business Integration    owner-module adapters, notification port, external integration gateway
L7 Governance and Ops      identity and tenant context, control plane, privacy and retention, observability, evaluation
```

Calls go downward only (L1 to L7 support); L7 components are used by every layer. No layer talks to a business module except through L6.

## 2. Layer responsibilities and components

### L1 User Interaction

| Component                                                  | Class                 | Responsibility                                                                              |
| ---------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------- |
| CMP-01 Assistant Launcher and Conversation Panel           | Existing - extend     | Give every signed-in person one place to talk or type to the assistant                      |
| CMP-02 Voice Capture and Speech Output Adapter             | Existing - extend     | Let the person speak and hear replies, with device fallbacks                                |
| CMP-03 Assistant Avatar and Interaction States             | Existing - reuse      | Show listening, thinking and speaking states in the product's own look                      |
| CMP-04 Optional Visual Experience (3D, camera overlay, AR) | New logical component | Optional richer visuals that never block the core                                           |
| CMP-05 Action Confirmation Surface                         | Existing - extend     | Show exactly what will change, using values read from the system, and take the person's tap |
| CMP-06 History and Privacy Settings Surface                | New logical component | Let the person see, correct and delete history and memory and control sensitive features    |

### L2 Interaction Management

| Component                                         | Class             | Responsibility                                                                            |
| ------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------- |
| CMP-07 Session and Conversation Manager           | Existing - extend | Own the lifecycle of a conversation: start, continue, expire, resume                      |
| CMP-08 Input Normalizer and Context Collector     | Existing - extend | Turn raw input and screen state into a clean, bounded request with untrusted hints marked |
| CMP-09 Response Delivery and Interruption Manager | Existing - extend | Deliver partial and final answers and stop cleanly on interruption                        |
| CMP-34 Offline Fallback Engine                    | Existing - reuse  | Keep basic commands working without the reasoning service                                 |

### L3 Assistant Orchestration

| Component                     | Class                         | Responsibility                                                                                     |
| ----------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------- |
| CMP-10 Assistant Gateway      | Existing - extend             | Single entry point for every assistant request                                                     |
| CMP-11 Assistant Orchestrator | New logical component         | Run one turn end to end: context, intent, plan, route, authorize, execute, verify, respond, record |
| CMP-12 Reasoning Service Port | External integration boundary | Boundary to whichever external reasoning capability the platform uses                              |

### L4 Intelligence Services

| Component                             | Class                          | Responsibility                                                                               |
| ------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------- |
| CMP-13 Conversational Intelligence    | Existing - extend              | Understand requests and phrase answers in the person's language and style                    |
| CMP-14 Business Context Service       | Existing - reuse               | Provide permission-filtered, dated facts with provenance                                     |
| CMP-15 Application Awareness Service  | Existing - reuse               | Know the screen and help operate it without submitting                                       |
| CMP-16 Knowledge Service              | Requires further investigation | Answer from approved written knowledge with citations                                        |
| CMP-17 Memory Service                 | New logical component          | Keep permitted preferences and facts under the person's control                              |
| CMP-18 Multimodal Service Bridge      | Existing - extend              | Route photos and documents to the existing analyses and return structured results for review |
| CMP-19 Proactive Intelligence Service | Existing - extend              | Notice situations early and surface them by permission                                       |
| CMP-20 Outcome Intelligence           | Existing - extend              | Learn whether advice and actions worked                                                      |

### L5 Business Action Governance

| Component                                   | Class                 | Responsibility                                                                    |
| ------------------------------------------- | --------------------- | --------------------------------------------------------------------------------- |
| CMP-21 Tool Catalogue and Registry          | Existing - extend     | One authoritative list of tools with contracts and risk                           |
| CMP-22 Tool Authorization and Policy Engine | Existing - extend     | Decide allow, confirm, approve or refuse for each tool call                       |
| CMP-23 Approval Manager                     | Existing - extend     | Issue and verify single-use approvals bound to the exact action                   |
| CMP-24 Execution Supervisor                 | New logical component | Run approved actions once, through owning-module endpoints, and verify the result |
| CMP-25 Audit and Decision Log               | Existing - extend     | Record who did what with which tool, version and outcome                          |

### L6 Existing Business Integration

| Component                                   | Class                          | Responsibility                                                            |
| ------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------- |
| CMP-26 Business Module Integration Adapters | Existing - reuse               | Reach business data and workflows only through owning modules             |
| CMP-27 Notification and Message Port        | Existing - reuse               | Draft and queue messages; delivery is mock only today                     |
| CMP-28 External Integration Gateway         | Requires further investigation | Any call to outside systems goes through the governed connector framework |

### L7 Governance and Operations

| Component                                         | Class                 | Responsibility                                                              |
| ------------------------------------------------- | --------------------- | --------------------------------------------------------------------------- |
| CMP-29 Identity, Authorization and Tenant Context | Existing - reuse      | Establish who is acting, for which tenant, with which permissions and scope |
| CMP-30 Assistant Control Plane                    | Existing - extend     | Switch, limit and meter the assistant                                       |
| CMP-31 Privacy and Retention Manager              | New logical component | Apply consent, retention and deletion to assistant data                     |
| CMP-32 Observability and Cost Governance          | Existing - extend     | See the health, latency, tool outcomes and cost units of the assistant      |
| CMP-33 Evaluation and Quality Harness             | Existing - reuse      | Measure quality and block regressions                                       |

## 3. Logical flow

```
Person -> L1 -> L2 (normalise, collect hints) -> L3 gateway (identity, limits, switches)
   -> orchestrator -> context (CMP-14) + memory (CMP-17) + knowledge (CMP-16)
   -> reasoning port (external) -> text and tool requests
   -> L5 catalogue + policy: allow | confirm | approve | refuse
   -> L6 owner module through its public interface  -> verify (re-read)
   -> response -> L2 -> L1 ;  audit at every step (CMP-25)
```

## 4. Layer 06 boundary note

The brief lists Agro Shop, Pharma Store, School, Hotel, Retail, Finance, Inventory, Procurement, Customer and Enterprise Administration. Only verified agro-retail modules are in scope; the other verticals are excluded by owner decision (PD-02). See `07`.
