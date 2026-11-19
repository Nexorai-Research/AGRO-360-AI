# Implementation Dependency Matrix

Status: **PLANNING DOCUMENT, Prompt 08. Documentation only: no application source, schema, migration, dependency, CI workflow, configuration or existing document was changed by this phase.** Scope: AGRO 360 AI Intelligent Business Assistant only; the three products excluded by Prompt 03 section 2 are outside every work package. No technology, provider or model is selected; unresolved items are recorded as decision dependencies. Baseline: AST-BL-001 v1.0.0 (`governance/`). Index: [IMPLEMENTATION_MASTER_PLAN.md](IMPLEMENTATION_MASTER_PLAN.md).

## 1. Dependency list

Declared dependencies come from the package definitions; **serialization** edges were added where two packages modify the same verified file and no dependency path ordered them (to avoid conflicting edits). Kind: D declared, S serialization.

| Package | Depends on (D)                 | Serialized after (S)                             | Enables                                                                 | Level |
| ------- | ------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------- | ----- |
| WP-F0   | -                              | -                                                | WP-F2, WP-F3, WP-T11a, WP-T1b, WP-T2a, WP-T2b                           | 0     |
| WP-T1a  | -                              | -                                                | WP-F1, WP-F4, WP-F5, WP-T11a, WP-T2b, WP-T6a                            | 0     |
| WP-T1b  | WP-F0                          | -                                                | WP-T12a, WP-T12e, WP-T14b, WP-T3a                                       | 1     |
| WP-F1   | WP-T1a                         | -                                                | WP-T2b                                                                  | 1     |
| WP-F2   | WP-F0                          | -                                                | WP-F3, WP-T14b                                                          | 1     |
| WP-F3   | WP-F0, WP-F2                   | -                                                | WP-T14b, WP-T3b, WP-T3c                                                 | 2     |
| WP-F4   | WP-T1a                         | -                                                | WP-T12a, WP-T12b, WP-T12c, WP-T12e, WP-T4, WP-T6b, WP-T6c, WP-T7        | 1     |
| WP-F5   | WP-T1a, WP-T2a                 | -                                                | -                                                                       | 2     |
| WP-T2a  | WP-F0                          | -                                                | WP-F5, WP-T2b, WP-T2c                                                   | 1     |
| WP-T2b  | WP-T1a, WP-T2a, WP-F0          | WP-F1                                            | WP-T10a, WP-T10b, WP-T10c, WP-T1c, WP-T2c, WP-T3a, WP-T3c, WP-T4, WP-T5 | 2     |
| WP-T1c  | WP-T2b                         | -                                                | WP-T13a, WP-T3a, WP-T5, WP-T7                                           | 3     |
| WP-T11a | WP-T1a, WP-F0                  | -                                                | WP-T11b                                                                 | 1     |
| WP-T2c  | WP-T2b, WP-T2a                 | -                                                | WP-T10a, WP-T10b, WP-T10c, WP-T11b, WP-T3c, WP-T3d, WP-T8               | 3     |
| WP-T3a  | WP-T1b, WP-T2b                 | WP-T1c                                           | WP-T12e, WP-T13a, WP-T13b, WP-T3b, WP-T3d, WP-T6c                       | 4     |
| WP-T3d  | WP-T3a                         | WP-T2c                                           | WP-T10a, WP-T10b, WP-T10c, WP-T13a, WP-T14b, WP-T3b, WP-T3c             | 5     |
| WP-T13a | WP-T3a, WP-T3d, WP-T1c         | -                                                | WP-T13b, WP-T13c, WP-T6c                                                | 6     |
| WP-T3b  | WP-T3a, WP-T3d, WP-F3, WP-T10a | -                                                | WP-T10b, WP-T10c, WP-T13b, WP-T13c, WP-T3c, WP-T8                       | 7     |
| WP-T3c  | WP-F3                          | WP-T2b, WP-T2c, WP-T3b, WP-T3d                   | WP-T10b, WP-T10c                                                        | 8     |
| WP-T13b | WP-T3a, WP-T3b                 | WP-T13a                                          | WP-T13c, WP-T6c                                                         | 8     |
| WP-T13c | WP-T3b                         | WP-T13a, WP-T13b                                 | WP-T6c                                                                  | 9     |
| WP-T10a | WP-T2b                         | WP-T2c, WP-T3d                                   | WP-T14a, WP-T3b, WP-T4, WP-T7                                           | 6     |
| WP-T10b | WP-T2b                         | WP-T2c, WP-T3b, WP-T3c, WP-T3d                   | WP-T10c, WP-T14a                                                        | 9     |
| WP-T10c | WP-T2b                         | WP-T10b, WP-T2c, WP-T3b, WP-T3c, WP-T3d          | -                                                                       | 10    |
| WP-T6a  | WP-T1a                         | -                                                | WP-T6b, WP-T6c, WP-T6d                                                  | 1     |
| WP-T6c  | WP-T6a, WP-F4                  | WP-T13a, WP-T13b, WP-T13c, WP-T3a                | WP-T12a, WP-T12b, WP-T12e, WP-T6b, WP-T7                                | 10    |
| WP-T6b  | WP-T6a                         | WP-F4, WP-T6c                                    | WP-T12a, WP-T12b, WP-T12e, WP-T6d, WP-T7                                | 11    |
| WP-T6d  | WP-T6a, WP-T6b                 | -                                                | -                                                                       | 12    |
| WP-T12a | WP-T1b                         | WP-F4, WP-T6b, WP-T6c                            | WP-T12b, WP-T12c, WP-T12d, WP-T12e, WP-T7                               | 12    |
| WP-T12b | WP-F4                          | WP-T12a, WP-T6b, WP-T6c                          | WP-T12e, WP-T7                                                          | 13    |
| WP-T12c | WP-F4                          | WP-T12a                                          | WP-T12d, WP-T12e                                                        | 13    |
| WP-T12e | WP-T1b, WP-T3a                 | WP-F4, WP-T12a, WP-T12b, WP-T12c, WP-T6b, WP-T6c | WP-T7                                                                   | 14    |
| WP-T4   | WP-T2b, WP-T10a, WP-F4         | -                                                | -                                                                       | 7     |
| WP-T5   | WP-T1c, WP-T2b                 | -                                                | -                                                                       | 4     |
| WP-T7   | WP-T1c, WP-T10a                | WP-F4, WP-T12a, WP-T12b, WP-T12e, WP-T6b, WP-T6c | -                                                                       | 15    |
| WP-T8   | WP-T3b, WP-T2c                 | -                                                | -                                                                       | 8     |
| WP-T11b | WP-T2c, WP-T11a                | -                                                | -                                                                       | 4     |
| WP-T12d | WP-T12a, WP-T12c               | -                                                | -                                                                       | 14    |
| WP-T9   | -                              | -                                                | -                                                                       | 0     |
| WP-T14a | WP-T10a, WP-T10b               | -                                                | WP-T14c                                                                 | 10    |
| WP-T14b | WP-F2, WP-F3, WP-T3d, WP-T1b   | -                                                | WP-T14c                                                                 | 6     |
| WP-T14c | WP-T14a, WP-T14b               | -                                                | -                                                                       | 11    |

Counts: 66 declared edges, 46 added serialization edges, 46 distinct; cycles: **0** (checked by depth-first search when this document was generated).

## 2. Shared-file conflicts that forced serialization

| File                                   | Packages that modify it                                           |
| -------------------------------------- | ----------------------------------------------------------------- |
| `apps/api/src/assistant-core.ts`       | WP-F1, WP-T2b, WP-T1c, WP-T3a, WP-T3d, WP-T13a, WP-T13b, WP-T13c  |
| `apps/api/src/assistant.controller.ts` | WP-T2b, WP-T2c, WP-T3d, WP-T3b, WP-T3c, WP-T10a, WP-T10b, WP-T10c |
| `apps/web/src/assistant-audio.js`      | WP-T6a, WP-T6d                                                    |
| `apps/web/src/assistant-avatar.js`     | WP-T12a, WP-T12c, WP-T12d                                         |
| `apps/web/src/assistant-env.js`        | WP-T6b, WP-T12b                                                   |
| `apps/web/src/assistant-tools.js`      | WP-T3a, WP-T13a, WP-T13b, WP-T13c, WP-T6c                         |
| `apps/web/src/assistant.js`            | WP-F4, WP-T6c, WP-T6b, WP-T12a, WP-T12b, WP-T12e, WP-T7           |
| `apps/web/src/flat.css`                | WP-T12a, WP-T12c, WP-T12e                                         |
| `evals/assistant/baseline.json`        | WP-T11a, WP-T11b                                                  |

## 3. Graph (Mermaid)

Solid arrows: declared dependency. Dotted: serialization. Class colours: ready, needs decision or approval, blocked, deferred.

```mermaid
graph TD
  WPF0 --> WPT1b
  WPT1a --> WPF1
  WPF0 --> WPF2
  WPF0 --> WPF3
  WPF2 --> WPF3
  WPT1a --> WPF4
  WPT1a --> WPF5
  WPT2a --> WPF5
  WPF0 --> WPT2a
  WPT1a --> WPT2b
  WPT2a --> WPT2b
  WPF0 --> WPT2b
  WPT2b --> WPT1c
  WPT1a --> WPT11a
  WPF0 --> WPT11a
  WPT2b --> WPT2c
  WPT2a --> WPT2c
  WPT1b --> WPT3a
  WPT2b --> WPT3a
  WPT3a --> WPT3d
  WPT3a --> WPT13a
  WPT3d --> WPT13a
  WPT1c --> WPT13a
  WPT3a --> WPT3b
  WPT3d --> WPT3b
  WPF3 --> WPT3b
  WPT10a --> WPT3b
  WPF3 --> WPT3c
  WPT3a --> WPT13b
  WPT3b --> WPT13b
  WPT3b --> WPT13c
  WPT2b --> WPT10a
  WPT2b --> WPT10b
  WPT2b --> WPT10c
  WPT1a --> WPT6a
  WPT6a --> WPT6c
  WPF4 --> WPT6c
  WPT6a --> WPT6b
  WPT6a --> WPT6d
  WPT6b --> WPT6d
  WPT1b --> WPT12a
  WPF4 --> WPT12b
  WPF4 --> WPT12c
  WPT1b --> WPT12e
  WPT3a --> WPT12e
  WPT2b --> WPT4
  WPT10a --> WPT4
  WPF4 --> WPT4
  WPT1c --> WPT5
  WPT2b --> WPT5
  WPT1c --> WPT7
  WPT10a --> WPT7
  WPT3b --> WPT8
  WPT2c --> WPT8
  WPT2c --> WPT11b
  WPT11a --> WPT11b
  WPT12a --> WPT12d
  WPT12c --> WPT12d
  WPT10a --> WPT14a
  WPT10b --> WPT14a
  WPF2 --> WPT14b
  WPF3 --> WPT14b
  WPT3d --> WPT14b
  WPT1b --> WPT14b
  WPT14a --> WPT14c
  WPT14b --> WPT14c
  WPF1 -.-> WPT2b
  WPT1c -.-> WPT3a
  WPT13a -.-> WPT13b
  WPT13a -.-> WPT13c
  WPT13b -.-> WPT13c
  WPF4 -.-> WPT6b
  WPF4 -.-> WPT12a
  WPF4 -.-> WPT12e
  WPF4 -.-> WPT7
  WPT6c -.-> WPT6b
  WPT6c -.-> WPT12a
  WPT6c -.-> WPT12b
  WPT6c -.-> WPT12e
  WPT6c -.-> WPT7
  WPT6b -.-> WPT12a
  WPT6b -.-> WPT12b
  WPT6b -.-> WPT12e
  WPT6b -.-> WPT7
  WPT12a -.-> WPT12b
  WPT12a -.-> WPT12e
  WPT12a -.-> WPT7
  WPT12b -.-> WPT12e
  WPT12b -.-> WPT7
  WPT12e -.-> WPT7
  WPT2b -.-> WPT3c
  WPT2c -.-> WPT3d
  WPT2c -.-> WPT3c
  WPT2c -.-> WPT10a
  WPT2c -.-> WPT10b
  WPT2c -.-> WPT10c
  WPT3d -.-> WPT3c
  WPT3d -.-> WPT10a
  WPT3d -.-> WPT10b
  WPT3d -.-> WPT10c
  WPT3b -.-> WPT3c
  WPT3b -.-> WPT10b
  WPT3b -.-> WPT10c
  WPT3c -.-> WPT10b
  WPT3c -.-> WPT10c
  WPT10b -.-> WPT10c
  WPT3a -.-> WPT6c
  WPT13a -.-> WPT6c
  WPT13b -.-> WPT6c
  WPT13c -.-> WPT6c
  WPT12a -.-> WPT12c
  WPT12c -.-> WPT12e
  classDef ready fill:#dff0d8,stroke:#3c763d
  classDef decide fill:#fcf8e3,stroke:#8a6d3b
  classDef blocked fill:#f2dede,stroke:#a94442
  classDef deferred fill:#eeeeee,stroke:#777777
  class WPF0,WPT1a,WPT1b,WPF1,WPF2,WPF3,WPF4,WPF5,WPT2a,WPT2b,WPT1c,WPT11a,WPT3a,WPT3d,WPT13a,WPT10a,WPT10b,WPT6a,WPT6c,WPT12a,WPT12e,WPT14a,WPT14b ready
  class WPT10c,WPT6b,WPT12b,WPT7,WPT9,WPT14c,WPT3c decide
  class WPT2c,WPT3b,WPT13b,WPT13c,WPT4,WPT5,WPT8,WPT11b blocked
  class WPT6d,WPT12c,WPT12d deferred
```

## 4. Matrix (row package depends on column package: D declared, S serialization)

Columns are numbered in the order of the list below.

1=WP-F0, 2=WP-T1a, 3=WP-T1b, 4=WP-F1, 5=WP-F2, 6=WP-F3, 7=WP-F4, 8=WP-F5, 9=WP-T2a, 10=WP-T2b, 11=WP-T1c, 12=WP-T11a, 13=WP-T2c, 14=WP-T3a, 15=WP-T3d, 16=WP-T13a, 17=WP-T3b, 18=WP-T3c, 19=WP-T13b, 20=WP-T13c, 21=WP-T10a, 22=WP-T10b, 23=WP-T10c, 24=WP-T6a, 25=WP-T6c, 26=WP-T6b, 27=WP-T6d, 28=WP-T12a, 29=WP-T12b, 30=WP-T12c, 31=WP-T12e, 32=WP-T4, 33=WP-T5, 34=WP-T7, 35=WP-T8, 36=WP-T11b, 37=WP-T12d, 38=WP-T9, 39=WP-T14a, 40=WP-T14b, 41=WP-T14c

| Package | 1   | 2   | 3   | 4   | 5   | 6   | 7   | 8   | 9   | 10  | 11  | 12  | 13  | 14  | 15  | 16  | 17  | 18  | 19  | 20  | 21  | 22  | 23  | 24  | 25  | 26  | 27  | 28  | 29  | 30  | 31  | 32  | 33  | 34  | 35  | 36  | 37  | 38  | 39  | 40  | 41  |
| ------- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WP-F0   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T1a  |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T1b  | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-F1   |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-F2   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-F3   | D   |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-F4   |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-F5   |     | D   |     |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T2a  | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T2b  | D   | D   |     | S   |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T1c  |     |     |     |     |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T11a | D   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T2c  |     |     |     |     |     |     |     |     | D   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T3a  |     |     | D   |     |     |     |     |     |     | D   | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T3d  |     |     |     |     |     |     |     |     |     |     |     |     | S   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T13a |     |     |     |     |     |     |     |     |     |     | D   |     |     | D   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T3b  |     |     |     |     |     | D   |     |     |     |     |     |     |     | D   | D   |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T3c  |     |     |     |     |     | D   |     |     |     | S   |     |     | S   |     | S   |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T13b |     |     |     |     |     |     |     |     |     |     |     |     |     | D   |     | S   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T13c |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | S   | D   |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T10a |     |     |     |     |     |     |     |     |     | D   |     |     | S   |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T10b |     |     |     |     |     |     |     |     |     | D   |     |     | S   |     | S   |     | S   | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T10c |     |     |     |     |     |     |     |     |     | D   |     |     | S   |     | S   |     | S   | S   |     |     |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T6a  |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T6c  |     |     |     |     |     |     | D   |     |     |     |     |     |     | S   |     | S   |     |     | S   | S   |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T6b  |     |     |     |     |     |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | D   | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T6d  |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | D   |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T12a |     |     | D   |     |     |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | S   | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T12b |     |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | S   | S   |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T12c |     |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | S   |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T12e |     |     | D   |     |     |     | S   |     |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     | S   | S   |     | S   | S   | S   |     |     |     |     |     |     |     |     |     |     |     |
| WP-T4   |     |     |     |     |     |     | D   |     |     | D   |     |     |     |     |     |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T5   |     |     |     |     |     |     |     |     |     | D   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T7   |     |     |     |     |     |     | S   |     |     |     | D   |     |     |     |     |     |     |     |     |     | D   |     |     |     | S   | S   |     | S   | S   |     | S   |     |     |     |     |     |     |     |     |     |     |
| WP-T8   |     |     |     |     |     |     |     |     |     |     |     |     | D   |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T11b |     |     |     |     |     |     |     |     |     |     |     | D   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T12d |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | D   |     | D   |     |     |     |     |     |     |     |     |     |     |     |
| WP-T9   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T14a |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | D   | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T14b |     |     | D   |     | D   | D   |     |     |     |     |     |     |     |     | D   |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |
| WP-T14c |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     |     | D   | D   |     |
