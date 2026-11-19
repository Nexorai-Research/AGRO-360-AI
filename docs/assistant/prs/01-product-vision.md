# 01 Intelligent Assistant Product Vision

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

## Vision

The AGRO 360 AI Intelligent Assistant is an **intelligent business operating assistant** inside the product: a colleague that every authorized person can talk or type to, that knows who they are and what they are looking at, that answers from the business's own data with sources, helps decide, prepares work for approval, performs authorized and confirmed actions, understands photos and documents, remembers only what the person allows, notices situations early, and checks that what it did actually happened.

It is not a chatbot. A chatbot answers questions. This assistant is accountable for outcomes under the person's own authority.

## Product objectives

| ID    | Objective                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------- |
| PO-01 | Understand natural language (English, Hindi, Marathi, Hinglish) and resolve what the person means |
| PO-02 | Communicate through text and voice with a clear, accessible interface                             |
| PO-03 | Understand the user's business context (who, which tenant, role, branch)                          |
| PO-04 | Understand the current application context (page, selection, workflow)                            |
| PO-05 | Retrieve authorized business information with source and freshness                                |
| PO-06 | Support business decisions with explained advice                                                  |
| PO-07 | Prepare and, when authorized and confirmed, execute business actions                              |
| PO-08 | Understand images and documents                                                                   |
| PO-09 | Remember permitted contextual information under the person's control                              |
| PO-10 | Proactively identify business situations worth attention                                          |
| PO-11 | Verify the outcome of executed actions                                                            |
| PO-12 | Operate safely: isolation, audit, privacy, cost control, switchable                               |

## Principles

1. **Same authority as the person.** It can do nothing the signed-in person cannot do (SR-02).
2. **Grounded.** Business figures come from the system with source and time; otherwise it says it does not know (FR-CNV-06, FR-CNV-07).
3. **Human decides.** It prepares; people approve; high-impact operations are never autonomous (FR-ACT-10).
4. **Private by default.** Memory, history, camera and microphone are opt-in (SR-10, SR-11).
5. **Preserve what exists.** The current assistant, its tools, voice, avatar, offline mode, governance switches and evals continue to work; requirements extend them.
6. **Core first.** Advanced visuals (3D, camera, AR) never block the core experience (FR-VIS-07..09 are ADV/FUT).
7. **Honest scope.** Only capabilities supported by existing modules are specified as deliverable; others are marked future.

## Where it stands today [V]

A text and voice assistant with 14 tools, streaming, offline rules, screen control, governance switches and a 67-case evaluation set exists. It reads business data through the user's own access, performs two confirmed writes, and has no persistent memory, knowledge retrieval, document flow, proactive surface or server-side approval. Of the 141 functional requirements in this specification, 47 describe existing behaviour to preserve, 50 extend partly existing behaviour and 44 are new.

## Success measures (proposed, owner to confirm)

Share of questions answered with a source; share of write actions completed without error and verified; evaluation pass rate versus baseline; time to answer on supported devices (measured first); number of permission or isolation incidents (target zero); proportion of users who keep the assistant enabled.
