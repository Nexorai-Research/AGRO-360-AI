# Cleanup log — 2026-11-01

Backup of the folder as it was before cleanup: `D:\Medhavya Systems\_backup_AGRO360_docs_2026-11-01_before-cleanup.zip` (256 files). Anything listed below can be restored from it.

Result: 166 files moved into the numbered structure, 12 delete operations (90 files), 7 empty legacy folders removed, 0 missing.

## Deleted (obsolete, outdated or duplicate)

| Removed item | Why |
|---|---|
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\_templates_v0.1_archive` | obsolete v0.1 scaffolds (79 files), replaced by authored v0.2 documents |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\AGRO360_Remaining_Documentation_Consolidated_V1.0.docx` | consolidated copy of the old scaffold content; outdated and misleading |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\AGRO360_Remaining_Documentation_Overview_V1.0.pdf` | overview of the old scaffold pack; outdated |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\AGRO360_Remaining_Document_Register_and_Traceability_V1.0.xlsx` | old 83-entry register with REMAINING statuses; superseded by Document Inventory Register and Open Decisions Register |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\01_SYSTEM_WIDE_ARCHITECTURE_INVARIANTS.md` | superseded by D2701 section 6 (INV-01..INV-10) and SAD V3.0 |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\02_OPEN_DECISIONS_AND_BLOCKERS.md` | superseded by Open Decisions Register |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\00_README_AND_DOCUMENT_CONTROL.md` | superseded by README.md index and Approval Record (status vocabulary moved to README) |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\CLAUDE_CODE_REMAINING_DOCUMENTATION_AND_EXECUTION_HANDOFF_V1.0.md` | outdated handoff prompt (documents are now authored) |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\README.txt` | outdated pack readme |
| `AGRO360_Phase_2_3_Download_Fix_Package\AGRO360_Phase_2_3_Download_Fix\AGRO360_Phase_2_3_ADR_and_Foundation_Contract_Freeze_V1.0.pdf` | PDF duplicate of the DOCX |
| `AGRO360_Phase_2_3_Download_Fix_Package\AGRO360_Phase_2_3_Download_Fix\CLAUDE_CODE_PHASE_2_3_FOUNDATION_FREEZE_HANDOFF_V1.0.md` | outdated handoff prompt |
| `AGRO360_Phase_2_3_Download_Fix_Package\AGRO360_Phase_2_3_Download_Fix\README.txt` | outdated readme |

## Kept but archived (superseded; in `99_Archive`)

| Old name | Archived as | Why |
|---|---|---|
| `Master\AGRO360_UIUX_v1.docx` | `99_Archive\Superseded_Duplicates\Doc08_UIUX_alternate_AGRO360_UIUX_v1.docx` | duplicate of a canonical Document (see README, Doc 08 / Doc 19) |
| `Master\AGRO19_v1_20261101.docx` | `99_Archive\Superseded_Duplicates\Doc19_alternate_AGRO19_v1_20261101.docx` | duplicate of a canonical Document (see README, Doc 08 / Doc 19) |
| `Master\AGRO360_Solution_Architecture_V2.0_Full_Feature_Coverage.docx` | `99_Archive\Superseded_Versions\Solution_Architecture_V2.0_Full_Feature_Coverage.docx` | superseded by a newer baseline |
| `Master\AGRO_360_AI_Use_Case_Specification_V2_Draft1_UC281-425.docx` | `99_Archive\Superseded_Versions\Use_Case_Specification_V2_Draft1_UC281-425_generic_template.docx` | superseded by a newer baseline |
| `Master\AGRO_360_AI_Master_Feature_to_Use_Case_Traceability_Matrix_V1.0.xlsx` | `99_Archive\Superseded_Versions\Traceability_Matrix_V1.0_numeric_anchors.xlsx` | superseded by a newer baseline |

## Canonical choices for duplicates (please confirm)

| Document | Canonical file | Archived alternative | Evidence for the choice |
|---|---|---|---|
| Doc 08 UI/UX | `Doc08_UIUX_Design_System_Screen_Specifications_V1.0.docx` (was `AGRO08.docx`) | `Doc08_UIUX_alternate_AGRO360_UIUX_v1.docx` | Matches the readiness audit description (24 screen specifications) and has 8 implementation work packages |
| Doc 19 Maintenance/Upgrade | `Doc19_Maintenance_Upgrade_Versioning_Technical_Debt_V1.0.docx` (was `AGRO19.docx`) | `Doc19_alternate_AGRO19_v1_20261101.docx` | Longer (29k vs 23k characters) and includes 15 acceptance criteria |

## All moves (old path → new path)

| Old path | New path |
|---|---|
| `AGRO360_Document_Inventory_Register_V1.0.md` | `01_Governance\Document_Inventory_Register_V1.0.md` |
| `Master\AGRO360_Approval_Record_V1.0.md` | `01_Governance\Approval_Record_V1.0.md` |
| `Master\AGRO360_Open_Decisions_Register_and_Remaining_Work_Queue_V1.0.xlsx` | `01_Governance\Open_Decisions_Register_and_Work_Queue_V1.0.xlsx` |
| `AGRO360_Master_Remaining_Documentation_Roadmap_V1.0.docx` | `01_Governance\Master_Remaining_Documentation_Roadmap_V1.0.docx` |
| `AGRO360_Master_Documentation_Gap_Analysis_V1.0.docx` | `01_Governance\Master_Documentation_Gap_Analysis_V1.0.docx` |
| `Master\AGRO28_Audit_Report_V1.docx` | `01_Governance\Readiness_Audit_28_Documents_V1.0.docx` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\03_CLAUDE_CODE_MASTER_EXECUTION_GOVERNANCE.md` | `01_Governance\Execution_Governance_V1.0.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\04_FINAL_PRODUCT_DOCUMENTATION_EXIT_CRITERIA.md` | `01_Governance\Documentation_Exit_Criteria_V1.0.md` |
| `Master\AGRO_360_AI_Master_Feature_to_Use_Case_Traceability_Matrix_V1.1.xlsx` | `02_Requirements\Doc01_Feature_to_Use_Case_Traceability_Matrix_V1.1.xlsx` |
| `Master\README_AGRO_360_AI_Traceability_V1.1.txt` | `02_Requirements\Doc01_Traceability_Matrix_V1.1_README.txt` |
| `Supplementary_Specs\Doc02_Requirements_Gap_and_Conflict_Analysis_V1.0.md` | `02_Requirements\Doc02_Requirements_Gap_and_Conflict_Analysis_V1.0.md` |
| `Master\AGRO_360_AI_Consolidated_Use_Case_Specification_V1.0.docx` | `02_Requirements\Doc03_Consolidated_Use_Case_Specification_V1.0.docx` |
| `Master\AGRO_360_AI_Draft_Use_Cases_for_Gap_Features_V0.1.docx` | `02_Requirements\Draft_Use_Cases_for_Gap_Features_V0.1.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M17_UC281-295_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M17_UC281-295_V1.2.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M18_UC296-315_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M18_UC296-315_V1.2.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M19_UC316-335_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M19_UC316-335_V1.2.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M20_UC336-350_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M20_UC336-350_V1.2.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M21_UC351-370_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M21_UC351-370_V1.2.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M22_UC371-390_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M22_UC371-390_V1.2.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M23_UC391-410_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M23_UC391-410_V1.2.docx` |
| `Module\AGRO_360_AI_Bespoke_Use_Case_Specification_M24_UC411-425_V1.2.docx` | `02_Requirements\Bespoke_Use_Case_Specs_M17-M24_V1.2\Bespoke_Use_Case_Specification_M24_UC411-425_V1.2.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M01_UC001-020_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M01_UC001-020_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M02_UC021-035_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M02_UC021-035_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M03_UC036-045_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M03_UC036-045_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M04_UC046-065_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M04_UC046-065_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M05_UC066-090_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M05_UC066-090_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M06_UC091-110_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M06_UC091-110_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M07_UC111-140_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M07_UC111-140_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M08_UC141-160_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M08_UC141-160_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M09_UC161-175_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M09_UC161-175_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M10_UC176-200_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M10_UC176-200_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M11_UC201-212_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M11_UC201-212_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M12_UC213-222_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M12_UC213-222_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M13_UC223-240_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M13_UC223-240_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M14_UC241-248_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M14_UC241-248_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M15_UC249-270_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M15_UC249-270_V1.1.docx` |
| `Module\AGRO_360_AI_Refined_Use_Case_Specification_M16_UC271-280_V1.1.docx` | `02_Requirements\Refined_Use_Case_Specs_M01-M16_V1.1\Refined_Use_Case_Specification_M16_UC271-280_V1.1.docx` |
| `Supplementary_Specs\S01_HR_Attendance_Payroll_Specification_V0.1.md` | `02_Requirements\Supplementary_Specs\S01_HR_Attendance_Payroll_Specification_V0.1.md` |
| `Supplementary_Specs\S02_Sales_Documents_Delivery_Promotions_Specification_V0.1.md` | `02_Requirements\Supplementary_Specs\S02_Sales_Documents_Delivery_Promotions_Specification_V0.1.md` |
| `Supplementary_Specs\S03_GST_Returns_Financial_Close_Bank_Reconciliation_Specification_V0.1.md` | `02_Requirements\Supplementary_Specs\S03_GST_Returns_Financial_Close_Bank_Reconciliation_Specification_V0.1.md` |
| `Supplementary_Specs\S04_Portals_and_Partner_Ordering_Specification_V0.1.md` | `02_Requirements\Supplementary_Specs\S04_Portals_and_Partner_Ordering_Specification_V0.1.md` |
| `Master\AGRO360_Software_Architecture_Document_V3.0.docx` | `03_Architecture\Software_Architecture_Document_V3.0.docx` |
| `Master\AGRO360_Architecture_Registers_V1.0.xlsx` | `03_Architecture\Architecture_Registers_V1.0.xlsx` |
| `Master\AGRO360_Feature_Architecture_Coverage_Matrix_V1.0.xlsx` | `03_Architecture\Feature_Architecture_Coverage_Matrix_V1.0.xlsx` |
| `AGRO360_Solution_Architecture_Blueprint_V1.0.md` | `03_Architecture\Solution_Architecture_Blueprint_V1.0.md` |
| `AGRO360_Technology_Specification_V2.docx` | `03_Architecture\Reference\Technology_Specification_V2.docx` |
| `AGRO360_Phase_2_3_Download_Fix_Package\AGRO360_Phase_2_3_Download_Fix\AGRO360_Phase_2_3_ADR_and_Foundation_Contract_Freeze_V1.0.docx` | `03_Architecture\Reference\Phase_2_3_ADR_and_Foundation_Contract_Freeze_V1.0.docx` |
| `AGRO360_Phase_2_3_Download_Fix_Package\AGRO360_Phase_2_3_Download_Fix\AGRO360_Phase_2_3_ADR_and_Foundation_Contract_Register_V1.0.xlsx` | `03_Architecture\Reference\Phase_2_3_ADR_and_Foundation_Contract_Register_V1.0.xlsx` |
| `AGRO360_Phase_2_5_Executable_Repository_Foundation_Specification_V1.0 (1).docx` | `03_Architecture\Reference\Phase_2_5_Executable_Repository_Foundation_Specification_V1.0.docx` |
| `AGRO360_Phase_2_6_Platform_Foundation_Implementation_Specification_V1.0.docx` | `03_Architecture\Reference\Phase_2_6_Platform_Foundation_Implementation_Specification_V1.0.docx` |
| `AGRO360_Phase_2_7_Transaction_Vertical_Slice_Specification_V1.0.docx` | `03_Architecture\Reference\Phase_2_7_Transaction_Vertical_Slice_Specification_V1.0.docx` |
| `AGRO360_Existing_Code_Reuse_and_New_System_Implementation_Blueprint_V1.0.docx` | `03_Architecture\Reference\Existing_Code_Reuse_and_New_System_Implementation_Blueprint_V1.0.docx` |
| `AGRO360_Repository_Assessment_and_Gap_Analysis_V1.0.docx` | `03_Architecture\Reference\Repository_Assessment_and_Gap_Analysis_V1.0.docx` |
| `Master\AGRO_360_AI_System_Architecture_and_Technical_Design_Specification_V1.0.docx` | `04_Engineering_Specifications\Doc04_System_Architecture_and_Technical_Design_V1.0.docx` |
| `Master\AGRO360_Database_Design_v1.docx` | `04_Engineering_Specifications\Doc05_Database_Design_ERD_Data_Dictionary_V1.0.docx` |
| `Master\AGRO360_API_v1.docx` | `04_Engineering_Specifications\Doc06_API_Integration_Contracts_Event_Architecture_V1.0.docx` |
| `Master\Security_Document_07.docx` | `04_Engineering_Specifications\Doc07_Security_Architecture_RBAC_Privacy_Compliance_V1.0.docx` |
| `Master\AGRO08.docx` | `04_Engineering_Specifications\Doc08_UIUX_Design_System_Screen_Specifications_V1.0.docx` |
| `Master\AGRO360_Notification_v1.docx` | `04_Engineering_Specifications\Doc09_Notification_Communication_Messaging_V1.0.docx` |
| `Master\AGRO360_Reporting_v1.docx` | `04_Engineering_Specifications\Doc10_Reporting_Analytics_BI_Dashboard_V1.0.docx` |
| `Master\AGRO360_D11.docx` | `04_Engineering_Specifications\Doc11_AI_ML_Intelligence_Forecasting_Predictive_Analytics_V1.0.docx` |
| `Master\AGRO360_D12.docx` | `04_Engineering_Specifications\Doc12_AI_Model_Lifecycle_Dataset_Engineering_MLOps_V1.0.docx` |
| `Master\AGRO360_D13.docx` | `04_Engineering_Specifications\Doc13_AI_Governance_Model_Risk_Human_Approval_V1.0.docx` |
| `Master\AGRO360_D14.docx` | `04_Engineering_Specifications\Doc14_Testing_Strategy_QA_Release_Acceptance_V1.0.docx` |
| `Master\AGRO360_D15.docx` | `04_Engineering_Specifications\Doc15_Deployment_DevOps_CICD_Infrastructure_V1.0.docx` |
| `Master\AGRO360_D16.docx` | `04_Engineering_Specifications\Doc16_Monitoring_Logging_Observability_Incident_Management_V1.0.docx` |
| `Master\D17_Backup_Recovery.docx` | `04_Engineering_Specifications\Doc17_Backup_DR_Business_Continuity_Retention_V1.0.docx` |
| `Master\AGRO18.docx` | `04_Engineering_Specifications\Doc18_Performance_Scalability_Capacity_Load_Testing_V1.0.docx` |
| `Master\AGRO19.docx` | `04_Engineering_Specifications\Doc19_Maintenance_Upgrade_Versioning_Technical_Debt_V1.0.docx` |
| `Master\AGRO20.docx` | `04_Engineering_Specifications\Doc20_Customer_Support_SLA_Product_Operations_V1.0.docx` |
| `Master\AGRO21.docx` | `04_Engineering_Specifications\Doc21_Licensing_Subscription_Billing_Commercial_Operations_V1.0.docx` |
| `Master\AGRO22.docx` | `04_Engineering_Specifications\Doc22_Product_Analytics_Usage_Intelligence_V1.0.docx` |
| `Master\AGRO23.docx` | `04_Engineering_Specifications\Doc23_Data_Governance_MDM_Data_Quality_Lifecycle_V1.0.docx` |
| `Master\AGRO24.docx` | `04_Engineering_Specifications\Doc24_Import_Export_Data_Migration_Bulk_Operations_V1.0.docx` |
| `Master\AGRO25.docx` | `04_Engineering_Specifications\Doc25_Multi_Tenant_SaaS_Tenant_Isolation_Organization_Management_V1.0.docx` |
| `Master\AGRO26.docx` | `04_Engineering_Specifications\Doc26_Enterprise_Identity_SSO_Access_Management_V1.0.docx` |
| `Master\D27.docx` | `04_Engineering_Specifications\Doc27_Enterprise_Administration_Access_Governance_V1.0.docx` |
| `Master\AGRO28.docx` | `04_Engineering_Specifications\Doc28_Workflow_Engine_Approvals_Rules_Management_V1.0.docx` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2601_Phase_2_6_Acceptance_Evidence_Report.md` | `05_Domain_Specifications\90_Evidence_Templates\D2601_Phase_2_6_Acceptance_Evidence_Report.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2602_Phase_2_6_Defect_Remediation_Register.md` | `05_Domain_Specifications\90_Evidence_Templates\D2602_Phase_2_6_Defect_Remediation_Register.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2603_Phase_2_6_Formal_Acceptance_Baseline_Record.md` | `05_Domain_Specifications\90_Evidence_Templates\D2603_Phase_2_6_Formal_Acceptance_Baseline_Record.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2701_Domain_Glossary_Bounded_Context_Catalogue.md` | `05_Domain_Specifications\10_Transaction_Core\D2701_Domain_Glossary_Bounded_Context_Catalogue.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2702_Transaction_ERD_Data_Dictionary.md` | `05_Domain_Specifications\10_Transaction_Core\D2702_Transaction_ERD_Data_Dictionary.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2703_Procurement_Functional_Specification.md` | `05_Domain_Specifications\10_Transaction_Core\D2703_Procurement_Functional_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2704_Goods_Receipt_Discrepancy_Specification.md` | `05_Domain_Specifications\10_Transaction_Core\D2704_Goods_Receipt_Discrepancy_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2705_Inventory_Ledger_Valuation_Specification.md` | `05_Domain_Specifications\10_Transaction_Core\D2705_Inventory_Ledger_Valuation_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2706_POS_Sales_Pricing_Tax_Contract.md` | `05_Domain_Specifications\10_Transaction_Core\D2706_POS_Sales_Pricing_Tax_Contract.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2707_Payment_Lifecycle_Provider_Adapter_Specification.md` | `05_Domain_Specifications\10_Transaction_Core\D2707_Payment_Lifecycle_Provider_Adapter_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2708_Finance_Posting_Chart_of_Accounts_Specification.md` | `05_Domain_Specifications\10_Transaction_Core\D2708_Finance_Posting_Chart_of_Accounts_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2709_OpenAPI_Event_Contract_Bundle.md` | `05_Domain_Specifications\10_Transaction_Core\D2709_OpenAPI_Event_Contract_Bundle.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2710_Transaction_State_Machines_Sequence_Diagrams.md` | `05_Domain_Specifications\10_Transaction_Core\D2710_Transaction_State_Machines_Sequence_Diagrams.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2711_Transaction_Security_Abuse_Case_Specification.md` | `05_Domain_Specifications\10_Transaction_Core\D2711_Transaction_Security_Abuse_Case_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2712_Transaction_Test_Strategy_Traceability_Matrix.md` | `05_Domain_Specifications\10_Transaction_Core\D2712_Transaction_Test_Strategy_Traceability_Matrix.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2713_Posting_Reconciliation_Exception_Runbook.md` | `05_Domain_Specifications\10_Transaction_Core\D2713_Posting_Reconciliation_Exception_Runbook.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2714_Phase_2_7_Acceptance_Evidence_Release_Record.md` | `05_Domain_Specifications\90_Evidence_Templates\D2714_Phase_2_7_Acceptance_Evidence_Release_Record.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2801_Customer_Returns_Refunds_Exchange.md` | `05_Domain_Specifications\11_Returns_Credit_Costing\D2801_Customer_Returns_Refunds_Exchange.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2802_Supplier_Returns_Debit_Notes.md` | `05_Domain_Specifications\11_Returns_Credit_Costing\D2802_Supplier_Returns_Debit_Notes.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2803_Customer_Credit_Receivables.md` | `05_Domain_Specifications\11_Returns_Credit_Costing\D2803_Customer_Credit_Receivables.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2804_Inventory_Costing_Valuation_Implementation.md` | `05_Domain_Specifications\11_Returns_Credit_Costing\D2804_Inventory_Costing_Valuation_Implementation.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2805_Returns_Adjustments_API_ERD_Test_Pack.md` | `05_Domain_Specifications\11_Returns_Credit_Costing\D2805_Returns_Adjustments_API_ERD_Test_Pack.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2901_Product_SKU_UOM_Price_Management.md` | `05_Domain_Specifications\12_ERP_Expansion\D2901_Product_SKU_UOM_Price_Management.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2902_Multi_Location_Warehouse_Transfers.md` | `05_Domain_Specifications\12_ERP_Expansion\D2902_Multi_Location_Warehouse_Transfers.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2903_Supplier_Procurement_Planning.md` | `05_Domain_Specifications\12_ERP_Expansion\D2903_Supplier_Procurement_Planning.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2904_Customer_Farmer_CRM.md` | `05_Domain_Specifications\12_ERP_Expansion\D2904_Customer_Farmer_CRM.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2905_Expenses_Cashbook_Treasury_Lite.md` | `05_Domain_Specifications\12_ERP_Expansion\D2905_Expenses_Cashbook_Treasury_Lite.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2906_Reporting_KPI_Semantic_Layer.md` | `05_Domain_Specifications\12_ERP_Expansion\D2906_Reporting_KPI_Semantic_Layer.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D2907_ERP_Expansion_API_ERD_Test_Pack.md` | `05_Domain_Specifications\12_ERP_Expansion\D2907_ERP_Expansion_API_ERD_Test_Pack.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3001_Farm_Plot_Crop_Cycle.md` | `05_Domain_Specifications\13_Agriculture\D3001_Farm_Plot_Crop_Cycle.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3002_Farm_Operations_Activity_Log.md` | `05_Domain_Specifications\13_Agriculture\D3002_Farm_Operations_Activity_Log.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3003_Agronomy_Advisory_Knowledge_Base.md` | `05_Domain_Specifications\13_Agriculture\D3003_Agronomy_Advisory_Knowledge_Base.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3004_Soil_Weather_Field_Data_Integration.md` | `05_Domain_Specifications\13_Agriculture\D3004_Soil_Weather_Field_Data_Integration.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3005_Input_Recommendation_Application_Records.md` | `05_Domain_Specifications\13_Agriculture\D3005_Input_Recommendation_Application_Records.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3006_Harvest_Farmer_Procurement_Traceability.md` | `05_Domain_Specifications\13_Agriculture\D3006_Harvest_Farmer_Procurement_Traceability.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3007_Agriculture_API_ERD_Test_Pack.md` | `05_Domain_Specifications\13_Agriculture\D3007_Agriculture_API_ERD_Test_Pack.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3101_Jurisdiction_Legal_Requirements_Register.md` | `05_Domain_Specifications\14_Compliance_Localization_Privacy\D3101_Jurisdiction_Legal_Requirements_Register.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3102_Tax_Invoice_Fiscal_Documents.md` | `05_Domain_Specifications\14_Compliance_Localization_Privacy\D3102_Tax_Invoice_Fiscal_Documents.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3103_Agri_Input_Regulatory_Compliance.md` | `05_Domain_Specifications\14_Compliance_Localization_Privacy\D3103_Agri_Input_Regulatory_Compliance.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3104_Localization_Language_Currency_Units.md` | `05_Domain_Specifications\14_Compliance_Localization_Privacy\D3104_Localization_Language_Currency_Units.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3105_Privacy_Retention_Data_Subject_Requests.md` | `05_Domain_Specifications\14_Compliance_Localization_Privacy\D3105_Privacy_Retention_Data_Subject_Requests.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3201_Offline_Capability_Finality_Policy.md` | `05_Domain_Specifications\15_Offline_Edge\D3201_Offline_Capability_Finality_Policy.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3202_Edge_Runtime_Local_Store.md` | `05_Domain_Specifications\15_Offline_Edge\D3202_Edge_Runtime_Local_Store.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3203_Synchronization_Conflict_Resolution.md` | `05_Domain_Specifications\15_Offline_Edge\D3203_Synchronization_Conflict_Resolution.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3204_Offline_POS_Branch_Continuity.md` | `05_Domain_Specifications\15_Offline_Edge\D3204_Offline_POS_Branch_Continuity.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3205_Edge_Security_Backup_DR_Runbook.md` | `05_Domain_Specifications\15_Offline_Edge\D3205_Edge_Security_Backup_DR_Runbook.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3301_AI_Governance_Human_Oversight.md` | `05_Domain_Specifications\16_AI\D3301_AI_Governance_Human_Oversight.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3302_AI_Service_Model_Lifecycle_Architecture.md` | `05_Domain_Specifications\16_AI\D3302_AI_Service_Model_Lifecycle_Architecture.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3303_Agriculture_AI_Use_Case_Catalogue.md` | `05_Domain_Specifications\16_AI\D3303_Agriculture_AI_Use_Case_Catalogue.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3304_RAG_Knowledge_Ingestion_Evaluation.md` | `05_Domain_Specifications\16_AI\D3304_RAG_Knowledge_Ingestion_Evaluation.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3305_Agent_Tool_MCP_Security_Workflow.md` | `05_Domain_Specifications\16_AI\D3305_Agent_Tool_MCP_Security_Workflow.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3306_ML_Data_Quality_Feature_Evaluation.md` | `05_Domain_Specifications\16_AI\D3306_ML_Data_Quality_Feature_Evaluation.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3307_AI_Monitoring_Incident_Runbook.md` | `05_Domain_Specifications\16_AI\D3307_AI_Monitoring_Incident_Runbook.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3401_Integration_Platform_Connector_Framework.md` | `05_Domain_Specifications\17_Integrations_Devices\D3401_Integration_Platform_Connector_Framework.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3402_Payments_Banking_Settlement.md` | `05_Domain_Specifications\17_Integrations_Devices\D3402_Payments_Banking_Settlement.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3403_WhatsApp_SMS_Email_Notifications.md` | `05_Domain_Specifications\17_Integrations_Devices\D3403_WhatsApp_SMS_Email_Notifications.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3404_Barcode_Printer_Scale_POS_Hardware.md` | `05_Domain_Specifications\17_Integrations_Devices\D3404_Barcode_Printer_Scale_POS_Hardware.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3405_External_Agriculture_Data_IoT.md` | `05_Domain_Specifications\17_Integrations_Devices\D3405_External_Agriculture_Data_IoT.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3501_UX_Research_Personas_Information_Architecture.md` | `05_Domain_Specifications\18_UX\D3501_UX_Research_Personas_Information_Architecture.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3502_Design_System_Component_Specification.md` | `05_Domain_Specifications\18_UX\D3502_Design_System_Component_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3503_Web_PWA_Functional_UX.md` | `05_Domain_Specifications\18_UX\D3503_Web_PWA_Functional_UX.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3504_Mobile_App_Offline_UX.md` | `05_Domain_Specifications\18_UX\D3504_Mobile_App_Offline_UX.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3505_Usability_Accessibility_Test_Plan.md` | `05_Domain_Specifications\18_UX\D3505_Usability_Accessibility_Test_Plan.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3601_Production_Deployment_Environment_Architecture.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3601_Production_Deployment_Environment_Architecture.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3602_SLO_SLI_Capacity_Performance_Specification.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3602_SLO_SLI_Capacity_Performance_Specification.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3603_Backup_Restore_DR_Continuity_Plan.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3603_Backup_Restore_DR_Continuity_Plan.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3604_Security_Architecture_Threat_Model.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3604_Security_Architecture_Threat_Model.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3605_Penetration_Test_Security_Acceptance.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3605_Penetration_Test_Security_Acceptance.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3606_Observability_Incident_Runbooks.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3606_Observability_Incident_Runbooks.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3607_Tenant_Provisioning_Billing_Subscription.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3607_Tenant_Provisioning_Billing_Subscription.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3608_Upgrade_Migration_Release_Management.md` | `05_Domain_Specifications\19_Platform_Operations_Security\D3608_Upgrade_Migration_Release_Management.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3701_Master_Requirements_Traceability_Matrix.md` | `05_Domain_Specifications\20_Quality_Release\D3701_Master_Requirements_Traceability_Matrix.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3702_System_Wide_Test_Strategy_Automation.md` | `05_Domain_Specifications\20_Quality_Release\D3702_System_Wide_Test_Strategy_Automation.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3703_Performance_Scale_Resilience_Test_Plan.md` | `05_Domain_Specifications\20_Quality_Release\D3703_Performance_Scale_Resilience_Test_Plan.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3704_Data_Migration_Customer_Onboarding_Runbook.md` | `05_Domain_Specifications\20_Quality_Release\D3704_Data_Migration_Customer_Onboarding_Runbook.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3705_Admin_Support_Customer_Operations_Manual.md` | `05_Domain_Specifications\20_Quality_Release\D3705_Admin_Support_Customer_Operations_Manual.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3706_Product_Release_Readiness_Go_Live_Checklist.md` | `05_Domain_Specifications\20_Quality_Release\D3706_Product_Release_Readiness_Go_Live_Checklist.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3707_User_Manuals_Role_Guides_Training.md` | `05_Domain_Specifications\20_Quality_Release\D3707_User_Manuals_Role_Guides_Training.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3708_Release_Notes_Version_Compatibility_Policy.md` | `05_Domain_Specifications\20_Quality_Release\D3708_Release_Notes_Version_Compatibility_Policy.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3801_Product_Requirements_Release_Scope_Baseline.md` | `05_Domain_Specifications\21_Product_Governance\D3801_Product_Requirements_Release_Scope_Baseline.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3802_Commercial_Packaging_Pricing_Support_Model.md` | `05_Domain_Specifications\21_Product_Governance\D3802_Commercial_Packaging_Pricing_Support_Model.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3803_Data_Ownership_Export_Exit_Strategy.md` | `05_Domain_Specifications\21_Product_Governance\D3803_Data_Ownership_Export_Exit_Strategy.md` |
| `AGRO360_Remaining_Documentation_Completion_Pack_V1.0\Individual_Documents\D3804_Architecture_Conformance_Technical_Debt_Register.md` | `05_Domain_Specifications\21_Product_Governance\D3804_Architecture_Conformance_Technical_Debt_Register.md` |
| `Master\AGRO360_UIUX_v1.docx` | `99_Archive\Superseded_Duplicates\Doc08_UIUX_alternate_AGRO360_UIUX_v1.docx` |
| `Master\AGRO19_v1_20261101.docx` | `99_Archive\Superseded_Duplicates\Doc19_alternate_AGRO19_v1_20261101.docx` |
| `Master\AGRO360_Solution_Architecture_V2.0_Full_Feature_Coverage.docx` | `99_Archive\Superseded_Versions\Solution_Architecture_V2.0_Full_Feature_Coverage.docx` |
| `Master\AGRO_360_AI_Use_Case_Specification_V2_Draft1_UC281-425.docx` | `99_Archive\Superseded_Versions\Use_Case_Specification_V2_Draft1_UC281-425_generic_template.docx` |
| `Master\AGRO_360_AI_Master_Feature_to_Use_Case_Traceability_Matrix_V1.0.xlsx` | `99_Archive\Superseded_Versions\Traceability_Matrix_V1.0_numeric_anchors.xlsx` |
