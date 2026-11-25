import { DomainError, MOBILE_MESSAGE, MOBILE_PATTERN, UUID_RE, isRepeatedDigits, normalizeMobile } from '#kernel';

// M02 rules from the refined UC spec (UC-027..030, 034). Values are those stated there; unresolved policies are NOT guessed (ADR 0004, M02-OD-*).

export interface FieldError {
  field: string;
  message: string;
}
export function validationError(errors: FieldError[]): DomainError {
  return new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
}

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** System roles every franchise gets (UC-003/028). Immutable; custom roles are created by cloning. Business permissions are added by the owning modules. */
export interface SystemRoleDef {
  key: string;
  name: string;
  permissions: readonly string[];
}
export const SYSTEM_ROLES: readonly SystemRoleDef[] = [
  {
    key: 'franchise_admin',
    name: 'Franchise Admin',
    permissions: [
      'integration.connector.manage',
      'integration.payment.use',
      'integration.payment.manage',
      'integration.feed.manage',
      'integration.task.manage',
      'integration.import.manage',
      'integration.device.manage',
      'integration.device.use',
      'integration.sync.use',
      'integration.sync.manage',
      'integration.job.view',
      'integration.job.manage',
      'integration.apikey.manage',
      'integration.webhook.manage',
      'integration.health.view',
      'integration.health.manage',
      'integration.backup.manage',
      'integration.retention.manage',
      'integration.idempotency.view',
      'ai.assistant.use',
      'ai.recommendation.view',
      'ai.recommendation.decide',
      'ai.audit.view',
      'ai.governance.manage',
      'comms.template.manage',
      'comms.channel.manage',
      'comms.rules.manage',
      'comms.campaign.manage',
      'comms.campaign.approve',
      'comms.log.view',
      'comms.notification.self',
      'identity.session.view',
      'identity.user.manage',
      'identity.role.manage',
      'identity.security.manage',
      'identity.approval.review',
      'org.config.view',
      'tax.gst_calculator.use',
      'org.company.manage',
      'org.licence.manage',
      'org.licence.override',
      'org.branch.manage',
      'org.warehouse.manage',
      'org.financial_year.manage',
      'org.tax.manage',
      'org.numbering.manage',
      'org.print.manage',
      'org.payment_mode.manage',
      'org.settings.manage',
      'org.document.view',
      'org.document.manage',
      'product.view',
      'product.create',
      'product.update',
      'product.deactivate',
      'product.category.manage',
      'product.brand.manage',
      'product.uom.manage',
      'product.tax.manage',
      'product.barcode',
      'product.import',
      'product.export',
      'product.regulated',
      'pricing.manage',
      'inventory.value.view',
      'inventory.view',
      'inventory.opening',
      'inventory.opening.late',
      'inventory.adjust.create',
      'inventory.adjust.approve',
      'inventory.transfer',
      'inventory.reorder.manage',
      'inventory.batch.manage',
      'inventory.batch.unblock',
      'inventory.batch.extend.approve',
      'inventory.damage',
      'inventory.fefo.override',
      'inventory.jobs.run',
      'purchase.view',
      'purchase.supplier.manage',
      'purchase.supplier.bank.manage',
      'purchase.supplier.bank.verify',
      'purchase.supplier.bank.view',
      'purchase.supplier.ledger.view',
      'purchase.order.create',
      'purchase.order.approve',
      'purchase.order.approve.unlimited',
      'purchase.order.send',
      'purchase.grn.create',
      'purchase.grn.approve_exception',
      'purchase.grn.reverse',
      'purchase.bill.create',
      'purchase.bill.direct',
      'purchase.bill.override',
      'purchase.return.create',
      'purchase.payment.create',
      'purchase.settings.manage',
      'reports.purchase',
      'customer.view',
      'customer.farm',
      'customer.crop',
      'customer.kyc',
      'customer.kyc.view',
      'customer.interaction',
      'customer.complaint',
      'customer.complaint.resolve',
      'customer.group',
      'customer.import',
      'customer.merge',
      'customer.segment',
      'customer.privacy',
      'territory.manage',
      'territory.assign',
      'crm.household.manage',
      'crm.plan.manage',
      'crm.service.manage',
      'crm.booking.manage',
      'crm.loyalty.manage',
      'agri.application.record',
      'privacy.consent.manage',
      'crm.preferences.manage',
      'crm.greeting.manage',
      'crm.calendar.manage',
      'agri.reference.manage',
      'customer.create',
      'customer.update',
      'customer.category.manage',
      'customer.consent',
      'customer.ledger.view',
      'credit.limit.manage',
      'credit.terms.manage',
      'credit.hold',
      'receipt.create',
      'receipt.allocate',
      'reports.receivables',
      'sales.view',
      'sales.pos.use',
      'sales.payment',
      'sales.credit',
      'sales.credit.override',
      'sales.discount',
      'sales.discount.unlimited',
      'sales.below_cost',
      'sales.price.override',
      'sales.price.override.unlimited',
      'sales.batch.override',
      'sales.wholesale',
      'sales.invoice.print',
      'sales.return',
      'sales.return.refund.unlimited',
      'sales.invoice.cancel',
      'sales.settings.manage',
      'pos.shift',
      'pos.dayend',
      'pos.dayend.override',
      'reports.sales',
      'credit.settings.manage',
      'credit.reminders',
      'credit.interest',
      'credit.followup',
      'credit.followup.assign',
      'credit.promise',
      'receipt.cheque',
      'credit.hold.override',
      'credit.writeoff',
      'credit.writeoff.approve',
      'credit.adjustment',
      'purchase.supplier.adjustment',
      'credit.guarantor',
      'credit.settlement',
      'credit.settlement.unlimited',
      'credit.limit.unlimited',
      'finance.account.view',
      'finance.account.manage',
      'finance.opening.manage',
      'finance.voucher.create',
      'finance.voucher.approve',
      'finance.voucher.restricted',
      'finance.voucher.reverse',
      'finance.bank.manage',
      'finance.period.lock',
      'finance.period.reopen',
      'finance.settings.manage',
      'reports.financial',
      'finance.expense.create',
      'finance.expense.approve',
      'finance.expense.pay',
      'finance.pettycash.manage',
      'finance.bankrec.manage',
      'finance.budget.manage',
      'finance.budget.approve',
      'finance.yearend.close',
      'finance.export.run',
      'finance.exception.manage',
      'finance.intercompany.manage',
      'compliance.gst.view',
      'compliance.gst.snapshot',
      'compliance.itc.manage',
      'compliance.rcm.manage',
      'compliance.tds.manage',
      'compliance.settings.manage',
      'compliance.restricted.manage',
      'compliance.restricted.global',
      'compliance.registration.manage',
      'compliance.authorisation.manage',
      'compliance.docs.manage',
      'compliance.vault.view',
      'compliance.rules.manage',
      'compliance.rules.approve',
      'compliance.evaluation.view',
      'compliance.override',
      'compliance.recall.manage',
      'compliance.trace.view',
      'compliance.trace.pii',
      'compliance.case.manage',
      'compliance.sample.manage',
      'compliance.quarantine.manage',
      'compliance.quarantine.approve',
      'compliance.authenticity.manage',
      'compliance.incident.report',
      'compliance.incident.view',
      'compliance.registers.view',
      'compliance.seed.manage',
      'compliance.reports.manage',
      'compliance.reports.approve',
      'compliance.evidence.export',
      'hr.employee.manage',
      'hr.attendance.manage',
      'hr.attendance.view',
      'hr.attendance.self',
      'hr.leave.approve',
      'hr.leave.self',
      'hr.salary.manage',
      'hr.salary.view',
      'hr.payroll.prepare',
      'hr.payroll.approve',
      'hr.payroll.pay',
      'hr.incentive.manage',
      'hr.field.manage',
      'hr.field.self',
      'hr.advance.manage',
      'hr.performance.view',
      'hr.payslip.self',
    ],
  },
  {
    key: 'branch_manager',
    name: 'Branch Manager',
    permissions: [
      'integration.payment.use',
      'integration.device.manage',
      'integration.device.use',
      'integration.task.manage',
      'integration.sync.use',
      'integration.sync.manage',
      'integration.health.view',
      'ai.assistant.use',
      'ai.recommendation.view',
      'ai.recommendation.decide',
      'comms.log.view',
      'comms.notification.self',
      'identity.session.view',
      'identity.approval.review',
      'org.config.view',
      'tax.gst_calculator.use',
      'org.document.view',
      'org.licence.manage',
      'org.warehouse.manage',
      'product.view',
      'inventory.view',
      'inventory.adjust.approve',
      'inventory.reorder.manage',
      'inventory.batch.manage',
      'inventory.batch.extend.approve',
      'purchase.view',
      'purchase.order.approve',
      'purchase.grn.approve_exception',
      'customer.view',
      'customer.farm',
      'customer.crop',
      'customer.kyc',
      'customer.kyc.view',
      'customer.interaction',
      'customer.complaint',
      'customer.complaint.resolve',
      'customer.group',
      'customer.merge',
      'customer.segment',
      'territory.assign',
      'crm.household.manage',
      'crm.plan.manage',
      'crm.service.manage',
      'crm.booking.manage',
      'agri.application.record',
      'crm.preferences.manage',
      'customer.create',
      'customer.update',
      'customer.consent',
      'customer.ledger.view',
      'credit.limit.manage',
      'credit.hold',
      'receipt.create',
      'reports.receivables',
      'sales.view',
      'sales.pos.use',
      'sales.payment',
      'sales.credit',
      'sales.credit.override',
      'sales.discount',
      'sales.price.override',
      'sales.batch.override',
      'sales.wholesale',
      'sales.invoice.print',
      'sales.return',
      'sales.invoice.cancel',
      'pos.shift',
      'pos.dayend',
      'reports.sales',
      'credit.followup',
      'credit.followup.assign',
      'credit.promise',
      'receipt.cheque',
      'credit.guarantor',
      'credit.settlement',
      'finance.account.view',
      'finance.voucher.create',
      'reports.financial',
      'finance.expense.create',
      'finance.pettycash.manage',
      'compliance.override',
      'compliance.recall.manage',
      'compliance.trace.view',
      'compliance.trace.pii',
      'compliance.case.manage',
      'compliance.registers.view',
      'compliance.incident.report',
      'compliance.evaluation.view',
      'compliance.seed.manage',
      'hr.attendance.view',
      'hr.attendance.self',
      'hr.leave.approve',
      'hr.leave.self',
      'hr.field.manage',
      'hr.performance.view',
      'hr.payslip.self',
    ],
  },
  {
    key: 'cashier',
    name: 'Cashier',
    permissions: [
      'integration.payment.use',
      'integration.device.use',
      'integration.sync.use',
      'comms.notification.self',
      'identity.session.view',
      'org.config.view',
      'tax.gst_calculator.use',
      'product.view',
      'inventory.view',
      'customer.view',
      'customer.farm',
      'customer.crop',
      'customer.interaction',
      'customer.complaint',
      'crm.preferences.manage',
      'customer.create',
      'sales.view',
      'sales.pos.use',
      'sales.payment',
      'sales.credit',
      'sales.discount',
      'sales.invoice.print',
      'sales.return',
      'pos.shift',
      'receipt.create',
      'credit.promise',
      'hr.attendance.self',
      'hr.leave.self',
      'hr.payslip.self',
    ],
  },
  {
    key: 'inventory_keeper',
    name: 'Inventory Keeper',
    permissions: [
      'integration.device.use',
      'integration.sync.use',
      'ai.assistant.use',
      'ai.recommendation.view',
      'comms.notification.self',
      'identity.session.view',
      'org.config.view',
      'tax.gst_calculator.use',
      'product.view',
      'product.create',
      'product.update',
      'product.category.manage',
      'product.brand.manage',
      'product.uom.manage',
      'product.barcode',
      'product.import',
      'product.export',
      'inventory.view',
      'inventory.opening',
      'inventory.adjust.create',
      'inventory.transfer',
      'inventory.reorder.manage',
      'inventory.batch.manage',
      'inventory.damage',
      'purchase.view',
      'purchase.grn.create',
      'compliance.registration.manage',
      'compliance.sample.manage',
      'compliance.quarantine.manage',
      'compliance.authenticity.manage',
      'compliance.trace.view',
      'compliance.registers.view',
      'compliance.seed.manage',
      'hr.attendance.self',
      'hr.leave.self',
      'hr.payslip.self',
    ],
  },
  {
    key: 'purchase_officer',
    name: 'Purchase Officer',
    permissions: [
      'integration.feed.manage',
      'ai.assistant.use',
      'ai.recommendation.view',
      'comms.notification.self',
      'identity.session.view',
      'org.config.view',
      'tax.gst_calculator.use',
      'product.view',
      'inventory.view',
      'inventory.reorder.manage',
      'purchase.view',
      'purchase.supplier.manage',
      'purchase.supplier.bank.manage',
      'purchase.supplier.ledger.view',
      'purchase.order.create',
      'purchase.order.send',
      'purchase.bill.create',
      'purchase.bill.direct',
      'purchase.return.create',
      'reports.purchase',
      'compliance.authorisation.manage',
      'compliance.authenticity.manage',
      'hr.attendance.self',
      'hr.leave.self',
      'hr.payslip.self',
    ],
  },
  {
    key: 'accountant',
    name: 'Accountant',
    permissions: [
      'integration.payment.use',
      'integration.payment.manage',
      'integration.task.manage',
      'integration.health.view',
      'ai.assistant.use',
      'comms.notification.self',
      'identity.session.view',
      'org.config.view',
      'tax.gst_calculator.use',
      'org.document.view',
      'org.financial_year.manage',
      'org.tax.manage',
      'org.payment_mode.manage',
      'product.view',
      'product.tax.manage',
      'inventory.value.view',
      'inventory.view',
      'purchase.view',
      'purchase.supplier.manage',
      'purchase.supplier.bank.manage',
      'purchase.supplier.bank.verify',
      'purchase.supplier.bank.view',
      'purchase.supplier.ledger.view',
      'purchase.bill.create',
      'purchase.bill.direct',
      'purchase.bill.override',
      'purchase.return.create',
      'purchase.payment.create',
      'reports.purchase',
      'customer.view',
      'customer.ledger.view',
      'credit.limit.manage',
      'credit.terms.manage',
      'receipt.create',
      'receipt.allocate',
      'reports.receivables',
      'sales.view',
      'sales.invoice.print',
      'reports.sales',
      'credit.interest',
      'credit.followup',
      'credit.promise',
      'receipt.cheque',
      'credit.writeoff',
      'finance.account.view',
      'finance.account.manage',
      'finance.opening.manage',
      'finance.voucher.create',
      'finance.voucher.reverse',
      'finance.bank.manage',
      'finance.period.lock',
      'reports.financial',
      'finance.expense.create',
      'finance.expense.pay',
      'finance.pettycash.manage',
      'finance.bankrec.manage',
      'finance.budget.manage',
      'finance.export.run',
      'finance.exception.manage',
      'finance.intercompany.manage',
      'compliance.gst.view',
      'compliance.gst.snapshot',
      'compliance.itc.manage',
      'compliance.rcm.manage',
      'compliance.tds.manage',
      'compliance.registers.view',
      'compliance.docs.manage',
      'compliance.vault.view',
      'compliance.reports.manage',
      'compliance.evidence.export',
      'compliance.evaluation.view',
      'hr.attendance.self',
      'hr.leave.self',
      'hr.payroll.pay',
      'hr.advance.manage',
      'hr.payslip.self',
    ],
  },
  {
    key: 'hr_manager',
    name: 'HR Manager',
    permissions: [
      'comms.notification.self',
      'identity.session.view',
      'org.config.view',
      'product.view',
      'hr.employee.manage',
      'hr.attendance.manage',
      'hr.attendance.view',
      'hr.attendance.self',
      'hr.leave.approve',
      'hr.leave.self',
      'hr.salary.manage',
      'hr.salary.view',
      'hr.payroll.prepare',
      'hr.incentive.manage',
      'hr.field.manage',
      'hr.advance.manage',
      'hr.performance.view',
      'hr.payslip.self',
    ],
  },
  {
    key: 'field_officer',
    name: 'Field Officer',
    permissions: [
      'integration.sync.use',
      'comms.notification.self',
      'identity.session.view',
      'org.config.view',
      'product.view',
      'customer.view',
      'customer.scope.territory',
      'customer.create',
      'customer.farm',
      'customer.crop',
      'customer.interaction',
      'customer.consent',
      'crm.household.manage',
      'crm.plan.manage',
      'crm.service.manage',
      'agri.application.record',
      'crm.preferences.manage',
      'credit.followup',
      'credit.promise',
      'hr.attendance.self',
      'hr.leave.self',
      'hr.field.self',
      'hr.payslip.self',
    ],
  },
  {
    key: 'auditor',
    name: 'Auditor',
    permissions: [
      'identity.session.view',
      'org.config.view',
      'org.document.view',
      'product.view',
      'inventory.view',
      'purchase.view',
      'purchase.supplier.ledger.view',
      'reports.purchase',
      'customer.view',
      'customer.ledger.view',
      'sales.view',
      'reports.sales',
      'reports.receivables',
      'finance.account.view',
      'reports.financial',
      'compliance.gst.view',
      'compliance.registers.view',
      'compliance.vault.view',
      'compliance.trace.view',
      'compliance.evaluation.view',
      'compliance.evidence.export',
      'compliance.incident.view',
    ],
  },
];
export const ADMIN_ROLE_KEY = 'franchise_admin';

export const LIMIT_KEYS = [
  'line_discount_pct',
  'bill_discount_pct',
  'price_override_pct',
  'credit_override_amount',
  'po_value_without_approval',
  'stock_adjustment_value',
  'cash_refund_amount',
  'credit_limit_amount',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

// Letters, digits and . _ - @ + (the characters the sign-in service accepts in a login name), 3 to 40 long, no spaces. Capitals do not make a different name (unique index on lower(username)).
const USERNAME_RE = /^[A-Za-z0-9._@+-]{3,40}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MONEY_RE = /^\d{1,15}(\.\d{1,4})?$/;

function text(o: Obj, f: string, errs: FieldError[], min: number, max: number, optional = false): string | null {
  const v = o[f];
  if (v === undefined || v === null || v === '') {
    if (!optional) errs.push({ field: f, message: 'is required' });
    return null;
  }
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) {
    errs.push({ field: f, message: `must be ${min}-${max} characters` });
    return null;
  }
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the purpose
  if (/[\u0000-\u001f\u007f]/.test(v)) {
    errs.push({ field: f, message: 'contains control characters' });
    return null;
  }
  return v.trim();
}
function uuidList(o: Obj, f: string, errs: FieldError[], opts: { min: number; max: number }): string[] {
  const v = o[f];
  if (!Array.isArray(v) || v.length < opts.min || v.length > opts.max || !v.every((x) => typeof x === 'string' && UUID_RE.test(x))) {
    errs.push({ field: f, message: `must be a list of ${opts.min}-${opts.max} ids (uuid)` });
    return [];
  }
  return [...new Set(v as string[])];
}

export interface UserInput {
  username: string;
  fullName: string;
  mobile: string;
  email: string | null;
  roleIds: string[];
  branchIds: string[];
  allBranches: boolean;
  defaultBranchId: string | null;
}

/** Cross-checks branch scope (UC-030): branches required unless all_branches; the default branch must be one of the allowed branches. */
export function checkBranchScope(allBranches: boolean, branchIds: readonly string[], defaultBranchId: string | null, errs: FieldError[]): void {
  if (!allBranches && branchIds.length === 0) errs.push({ field: 'branchIds', message: 'at least one branch is required unless allBranches is set' });
  if (defaultBranchId !== null && !allBranches && !branchIds.includes(defaultBranchId))
    errs.push({ field: 'defaultBranchId', message: 'must be one of the allowed branches' });
}

export function parseCreateUser(body: unknown): UserInput {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const allowed = new Set(['username', 'fullName', 'mobile', 'email', 'roleIds', 'branchIds', 'allBranches', 'defaultBranchId']);
  for (const k of Object.keys(body)) if (!allowed.has(k)) errs.push({ field: k, message: 'is not an accepted field' }); // mass-assignment guard (AB-11): status, tenant, sub...
  const username = text(body, 'username', errs, 3, 40);
  if (username !== null && !USERNAME_RE.test(username)) errs.push({ field: 'username', message: 'use 3 to 40 letters, numbers or . _ - @ + (no spaces)' });
  const fullName = text(body, 'fullName', errs, 2, 120);
  // "+91 90000 66120" and "90000 66120" are accepted and stored as 10 digits; the number must start 6-9 and not be one repeated digit
  const mobile = text({ ...body, mobile: typeof body.mobile === 'string' ? normalizeMobile(body.mobile.trim()) : body.mobile }, 'mobile', errs, 10, 10);
  if (mobile !== null && (!MOBILE_PATTERN.test(mobile) || isRepeatedDigits(mobile))) errs.push({ field: 'mobile', message: MOBILE_MESSAGE });
  const email = text(body, 'email', errs, 3, 254, true);
  if (email !== null && !EMAIL_RE.test(email)) errs.push({ field: 'email', message: 'is not a valid email address' });
  const roleIds = uuidList(body, 'roleIds', errs, { min: 1, max: 20 });
  const allBranches = body.allBranches === true;
  if (body.allBranches !== undefined && typeof body.allBranches !== 'boolean') errs.push({ field: 'allBranches', message: 'must be true or false' });
  const branchIds = body.branchIds === undefined && allBranches ? [] : uuidList(body, 'branchIds', errs, { min: allBranches ? 0 : 1, max: 200 });
  const def = body.defaultBranchId === undefined || body.defaultBranchId === null ? null : String(body.defaultBranchId);
  if (def !== null && !UUID_RE.test(def)) errs.push({ field: 'defaultBranchId', message: 'must be a branch id (uuid)' });
  checkBranchScope(allBranches, branchIds, def, errs);
  if (errs.length) throw validationError(errs);
  return {
    username: username!,
    fullName: fullName!,
    mobile: mobile!,
    email: email ? email.toLowerCase() : null,
    roleIds,
    branchIds,
    allBranches,
    defaultBranchId: def ?? branchIds[0] ?? null,
  };
}

export interface UserPatch {
  fullName?: string;
  mobile?: string;
  email?: string | null;
  roleIds?: string[];
  branchIds?: string[];
  allBranches?: boolean;
  defaultBranchId?: string | null;
}
export function parsePatchUser(body: unknown): UserPatch {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const allowed = new Set(['fullName', 'mobile', 'email', 'roleIds', 'branchIds', 'allBranches', 'defaultBranchId']);
  for (const k of Object.keys(body)) {
    if (!allowed.has(k))
      errs.push({ field: k, message: ['username', 'status', 'keycloakSub'].includes(k) ? 'cannot be changed here' : 'is not an accepted field' });
  }
  const p: UserPatch = {};
  if (body.fullName !== undefined) {
    const v = text(body, 'fullName', errs, 2, 120);
    if (v !== null) p.fullName = v;
  }
  if (body.mobile !== undefined) {
    // a typo in the mobile can now be fixed here; same rule as on create
    const v = text({ mobile: typeof body.mobile === 'string' ? normalizeMobile(body.mobile.trim()) : body.mobile }, 'mobile', errs, 10, 10);
    if (v !== null && (!MOBILE_PATTERN.test(v) || isRepeatedDigits(v))) errs.push({ field: 'mobile', message: MOBILE_MESSAGE });
    else if (v !== null) p.mobile = v;
  }
  if (body.email !== undefined) {
    if (body.email === null) p.email = null;
    else {
      const v = text(body, 'email', errs, 3, 254);
      if (v !== null && !EMAIL_RE.test(v)) errs.push({ field: 'email', message: 'is not a valid email address' });
      else if (v !== null) p.email = v.toLowerCase();
    }
  }
  if (body.roleIds !== undefined) p.roleIds = uuidList(body, 'roleIds', errs, { min: 1, max: 20 });
  if (body.branchIds !== undefined) p.branchIds = uuidList(body, 'branchIds', errs, { min: 0, max: 200 });
  if (body.allBranches !== undefined) {
    if (typeof body.allBranches !== 'boolean') errs.push({ field: 'allBranches', message: 'must be true or false' });
    else p.allBranches = body.allBranches;
  }
  if (body.defaultBranchId !== undefined) {
    if (body.defaultBranchId === null) p.defaultBranchId = null;
    else if (typeof body.defaultBranchId !== 'string' || !UUID_RE.test(body.defaultBranchId))
      errs.push({ field: 'defaultBranchId', message: 'must be a branch id (uuid)' });
    else p.defaultBranchId = body.defaultBranchId;
  }
  if (errs.length) throw validationError(errs);
  return p;
}

export function parseRoleName(v: unknown): string {
  const errs: FieldError[] = [];
  const n = text({ name: v }, 'name', errs, 2, 60);
  if (errs.length) throw validationError(errs);
  return n!;
}

export function parsePermissionCodes(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 500 || !v.every((x) => typeof x === 'string' && /^[a-z]+(\.[a-z_]+){1,3}$/.test(x)))
    throw validationError([{ field: 'permissions', message: 'must be a list of permission codes' }]);
  return [...new Set(v as string[])].sort();
}

export function parseLimits(body: unknown): Map<LimitKey, string> {
  const errs: FieldError[] = [];
  if (!isObj(body) || !isObj(body.limits)) throw validationError([{ field: 'limits', message: 'must be an object of limit -> value' }]);
  const out = new Map<LimitKey, string>();
  for (const [k, raw] of Object.entries(body.limits)) {
    if (!(LIMIT_KEYS as readonly string[]).includes(k)) {
      errs.push({ field: `limits.${k}`, message: 'is not a known limit' });
      continue;
    }
    const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
    if (!MONEY_RE.test(s)) errs.push({ field: `limits.${k}`, message: 'must be a non-negative decimal with at most 4 fraction digits' });
    else if (k.endsWith('_pct') && Number(s) > 100) errs.push({ field: `limits.${k}`, message: 'a percentage cannot exceed 100' });
    else out.set(k as LimitKey, s);
  }
  if (errs.length) throw validationError(errs);
  return out;
}
