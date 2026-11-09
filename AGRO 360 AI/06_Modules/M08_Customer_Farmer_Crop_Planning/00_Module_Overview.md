# M08 - Customer, Farmer & Crop Planning

| | |
|---|---|
| Database schema | `customer` |
| First release | R3 |
| Use cases owned | 35 |
| Features owned | 38 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Customer and farmer profiles, farms and land parcels, crop cycles and plans, categories, 360 view, consent, interactions and complaints, groups and FPOs, territories, field officers, loyalty tiers.

## Aggregates / lifecycle

Customer/Farmer
Household
Farm & LandParcel
CropCycle & CropPlan
ConsentRecord
Interaction/FieldVisit
Complaint (OPEN→RESOLVED)
FarmerGroup
Territory/Village
AgriEvent

## Commands

RegisterFarmer, RecordConsent/Withdraw, LogVisit, RaiseComplaint, MergeDuplicates, AnonymizeCustomer

## Events

CustomerCreated, ConsentGranted, ConsentWithdrawn, ComplaintResolved, CustomerAnonymized

## Queries / read models

Customer360, PurchaseHistory, Segments, VillageDirectory

## Depends on (public ports only)

Communications (M14) consent enforcement; Credit (M09)

## Data classification

Personal and farmer data (high sensitivity); consent-bound

## Key invariants

Consent enforced at the communication and analytics boundary; deletion = anonymization preserving ledgers; duplicates merged with audit.

## Domain documents

D2904, D3001–D3006, D3105

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
