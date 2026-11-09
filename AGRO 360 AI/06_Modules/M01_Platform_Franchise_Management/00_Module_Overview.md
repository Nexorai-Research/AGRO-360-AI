# M01 - Platform & Franchise Management

| | |
|---|---|
| Database schema | `platform` |
| First release | R0 |
| Use cases owned | 24 |
| Features owned | 7 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Tenant (franchise) lifecycle, subscription plans, entitlements, usage limits, platform users, global masters, platform audit, plan billing, white-label.

## Aggregates / lifecycle

Franchise/Tenant (DRAFT→ACTIVE→SUSPENDED→TERMINATED)
Plan & PlanVersion
Entitlement
UsageCounter
PlatformUser
GlobalTemplate

## Commands

CreateFranchise, ProvisionDefaults, AssignPlan, SuspendFranchise, TerminateWithExport, StartSupportSession

## Events

FranchiseCreated, FranchiseSuspended, EntitlementChanged, UsageLimitReached, SupportSessionStarted

## Queries / read models

FranchiseList, FranchiseHealth, PlatformDashboard, UsageByPlan

## Depends on (public ports only)

Identity (M02) for admin invite; Messaging (M14) for invites; Object storage for exports

## Data classification

Business-confidential; tenant metadata; support-access evidence

## Key invariants

Provisioning is idempotent and atomic; support access time-boxed, reason-coded, audited; terminate = export first then retain per policy.

## Domain documents

Doc 25, Doc 21, Doc 20, Doc 27, D3607, D3802, D3803

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
