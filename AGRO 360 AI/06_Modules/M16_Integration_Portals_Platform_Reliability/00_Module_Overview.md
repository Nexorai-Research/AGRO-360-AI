# M16 - Integration, Portals & Platform Reliability

| | |
|---|---|
| Database schema | `integration` |
| First release | R8 |
| Use cases owned | 39 |
| Features owned | 41 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Payment gateway and UPI, public API and webhooks, connectors, offline sync, backup and restore, import wizard, monitoring and health, device adapters, portals (dealer, supplier, B2B), workflow engine, security hardening.

## Aggregates / lifecycle

Connector & CredentialRef
WebhookSubscription & Delivery
SyncCheckpoint & Conflict
ImportJob
BackupJob
DeviceAdapter
WorkflowDefinition/Instance
PortalAccount

## Commands

CallConnector, DeliverWebhook, PushSync/PullSync, RunImport, RestoreBackup, PublishWorkflow

## Events

WebhookDelivered, SyncConflictDetected, ImportCompleted, BackupCompleted

## Queries / read models

SyncHealth, ConnectorHealth, ServiceHealth

## Depends on (public ports only)

All modules through public commands only

## Data classification

Mixed; secrets by reference only

## Key invariants

At-least-once delivery with idempotent consumers; signed webhooks; no last-write-wins for money or stock; secrets in vault.

## Domain documents

D3401, D3402, D3405, D3201–D3205, D3404, D3601–D3608, Doc 06, Doc 24, Doc 28

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
