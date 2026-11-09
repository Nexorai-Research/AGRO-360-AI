# M14 - Communications & Notifications

| | |
|---|---|
| Database schema | `comms` |
| First release | R4 |
| Use cases owned | 8 |
| Features owned | 6 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Templates, SMS/WhatsApp/email channels, in-app notification centre, event alerts, campaigns, delivery logs, opt-out handling.

## Aggregates / lifecycle

MessageTemplate (approved)
Channel/Provider
Notification
Campaign
DeliveryLog
OptOut

## Commands

SendMessage, CreateCampaign, RecordOptOut

## Events

MessageSent, MessageDelivered, OptOutRecorded

## Queries / read models

NotificationInbox, DeliveryStatus

## Depends on (public ports only)

Consent (M08); Provider adapters

## Data classification

Personal contact data

## Key invariants

No promotional send without valid consent and approved template; provider limits and opt-out honoured.

## Domain documents

D3403, Doc 09

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
