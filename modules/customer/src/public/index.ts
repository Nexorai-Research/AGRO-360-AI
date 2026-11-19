// Public surface of M08 Customer (#customer). Built: registration, search / quick add, categories, consent history, duplicate detection (UC-141, 144, 147, 112, 154 partly).
export {
  listCategories,
  createCategory,
  updateCategory,
  getCustomer,
  searchCustomers,
  createCustomer,
  updateCustomer,
  setCustomerStatus,
  requireActiveCustomer,
  findDuplicates,
  getConsents,
  setConsents,
  hasConsent,
  consentState,
  customerProvisioner,
} from '../application/customers.ts';
export type { CategoryView, CustomerView, ConsentView } from '../application/customers.ts';

// ---- slice 1: territories, farms, crops (UC-142, 143, 157, 158, 337..339, 341) ----
export {
  listVillages,
  getVillage,
  createVillage,
  updateVillage,
  importVillages,
  listTerritories,
  getTerritory,
  createTerritory,
  updateTerritory,
  setTerritoryAssignees,
  territoryAssignmentHistory,
  territoriesOfOfficer,
  officerCustomersSql,
} from '../application/territory.ts';
export type { VillageView, TerritoryView, VillageImportResult } from '../application/territory.ts';
export { listFarms, createFarm, updateFarm, createPlot, getPlot, updatePlot, landSummary } from '../application/farms.ts';
export type { FarmView, PlotView } from '../application/farms.ts';
export {
  listCrops,
  getCrop,
  createCrop,
  addVariety,
  reviewCrop,
  setCropStatus,
  listPlans,
  getPlan,
  createPlan,
  updatePlan,
  transitionPlan,
  logPlanStage,
  planLog,
  plotHistory,
  expectedHarvestFor,
  currentCrops,
  listPurchasePlans,
  getPurchasePlan,
  createPurchasePlan,
  updatePurchasePlan,
  deletePurchasePlan,
  setPurchasePlanStatus,
  planVariation,
  planWindow,
  demandEstimate,
  upcomingNeeds,
  seasonPair,
} from '../application/crops.ts';
export type { CropView, PlanView, PlanLogView, PurchasePlanView } from '../application/crops.ts';
export { SEASONS, seasonOf, seasonWindow, previousSeason, toAcres, maskIdentifier, deriveStage } from '../domain/agri.ts';

// ---- slice 2: interactions, complaints, KYC, groups, households, applications, service cases, bookings (UC-146, 149..152, 336, 340, 342..344, 348) ----
export {
  correctInteraction,
  voidInteraction,
  createInteraction,
  listInteractions,
  interactionPhoto,
  listTasks,
  completeTask,
  reassignTask,
  createTask,
} from '../application/interactions.ts';
export type { InteractionView, TaskView, AttachmentView } from '../application/interactions.ts';
export {
  getSlaPolicy,
  setSlaPolicy,
  createComplaint,
  getComplaint,
  complaintPhoto,
  listComplaints,
  transitionComplaint,
  commentComplaint,
  assignComplaint,
  raiseSupplierClaim,
  rateComplaint,
  escalateBreachedComplaints,
  complaintTrends,
  customerComplaintSummary,
} from '../application/complaints.ts';
export type { ComplaintView, PurchaseFacts } from '../application/complaints.ts';
export { aesGcmCipher, kycNotConfigured, uploadKyc, updateKyc, listKyc, downloadKyc, removeKyc, kycAccessLog, logKycAccess } from '../application/kyc.ts';
export type { KycCipher, KycView, KycAccessView } from '../application/kyc.ts';
export {
  listGroups,
  getGroup,
  createGroup,
  updateGroup,
  changeGroupMembers,
  dissolveGroup,
  getHousehold,
  householdOf,
  createHousehold,
  updateHousehold,
  removeFromHousehold,
  householdMemberIds,
  listContacts,
  addContact,
  removeContact,
} from '../application/groups.ts';
export type { GroupView, HouseholdView, ContactView } from '../application/groups.ts';
export {
  listApplications,
  getApplication,
  createApplication,
  verifyApplication,
  applicationsByBatch,
  listCases,
  getCase,
  createCase,
  updateCase,
  voidCase,
  listServiceTypes,
  createServiceType,
  updateServiceType,
  createSlots,
  listSlots,
  cancelSlot,
  listBookings,
  getBooking,
  createBooking,
  confirmBooking,
  cancelBooking,
  rescheduleBooking,
  completeBooking,
  bookingsNeedingReminder,
  markBookingsReminded,
} from '../application/field-service.ts';
export type { ApplicationView, ApplicationFacts, CaseView, ServiceTypeView, SlotView, BookingView } from '../application/field-service.ts';

// ---- slice 3: consent registry, preferences, calendar, greetings, import, merge ----
export {
  listPurposes,
  savePurpose,
  setPurposeStatus,
  publishWording,
  wordingHistory,
  consentCoverage,
  getPreference,
  setPreference,
} from '../application/privacy.ts';
export type { PurposeView, PreferenceView } from '../application/privacy.ts';
export { listEvents, createEvent, updateEvent, listGreetingRules, createGreetingRule, updateGreetingRule, dueGreetings } from '../application/outreach.ts';
export type { EventView, GreetingRuleView, DueGreeting } from '../application/outreach.ts';
export {
  importTemplateCsv,
  validateCustomerImport,
  commitCustomerImport,
  importSummary as customerImportSummary,
  importReportCsv as customerImportReportCsv,
  listCustomerImports,
} from '../application/bulk.ts';
export type { OpeningDues, ImportSummary as CustomerImportSummary } from '../application/bulk.ts';
export { customerAliases, findDuplicateGroups, mergeCustomers, undoMerge, listMerges } from '../application/merge.ts';
export type { MergeLedger, MergeView, DuplicateGroup } from '../application/merge.ts';
export { inQuietHours } from '../domain/privacy.ts';
export {
  listSegments,
  getSegment,
  createSegment,
  updateSegment,
  validateRules,
  previewSegment,
  segmentMembers,
  evaluateRules,
} from '../application/segments.ts';
export type { SegmentView, SegmentFacts, SegmentMember } from '../application/segments.ts';
export { anonymizeCustomer, listPrivacyRequests } from '../application/lifecycle.ts';
export type { AnonymizeDeps, PrivacySummary } from '../application/lifecycle.ts';
export {
  listTiers,
  createTier,
  updateTier,
  eligibleTier,
  applyTier,
  getLoyalty,
  adjustPoints,
  creditPoints,
  redeemPoints,
  restorePoints,
  accruePurchasePoints,
  SPEND_PER_POINT,
  pointsLedger,
  tierMigration,
} from '../application/loyalty.ts';
export type { TierView, LoyaltyView, LoyaltyStats } from '../application/loyalty.ts';
export { startPortalOtp, verifyPortalOtp, portalSessionCustomer, revokePortalSession, portalSessions, SESSION_HOURS } from '../application/portal.ts';

export { partitionVisible, scopeFilter, scopedCustomersSql } from '../application/scope.ts';
export type { ScopeWho } from '../application/scope.ts';
export * from '../application/open-documents.ts';
export * from '../application/group-allocation.ts';
export { customerQualityCounts } from '../application/ai-quality.ts';
export type { CustomerQualityCounts } from '../application/ai-quality.ts';
