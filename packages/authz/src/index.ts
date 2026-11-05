// Authorization library (SAD V3.0 §10): default-deny RBAC + tenant isolation + branch scope + maker-checker.
// Pure functions, no framework or database access, so the same rules run in the API, workers and tests.

/** Permission codes follow `<domain>.<resource>.<verb>` (ruling CF-05). Business modules register theirs as they are built. */
export type Permission = string;

export const ROLES = [
  'platform_admin',
  'platform_support',
  'franchise_admin',
  'branch_manager',
  'cashier',
  'inventory_keeper',
  'purchase_officer',
  'accountant',
  'hr_manager',
  'field_officer',
  'auditor',
] as const;
export type Role = (typeof ROLES)[number];

/**
 * Role -> permissions. The foundation defines only the platform permissions; modules extend this map when they are implemented.
 * A role not listed here, or a permission not granted, is denied.
 */
export const ROLE_PERMISSIONS: Readonly<Record<string, readonly Permission[]>> = {
  platform_admin: [
    'platform.tenant.view',
    'platform.tenant.manage',
    'platform.diagnostics.use',
    // M01 (UC-001..011, 018, 422). `.pii` unmasks franchise contact data; support does NOT hold it (UC-005/006).
    'platform.franchise.create',
    'platform.franchise.read',
    'platform.franchise.update',
    'platform.franchise.suspend',
    'platform.franchise.pii',
    'platform.plan.read',
    'platform.plan.manage',
    'platform.subscription.manage',
    'platform.entitlement.manage',
    'platform.audit.read',
  ],
  platform_support: ['platform.tenant.view', 'platform.franchise.read', 'platform.plan.read'],
  franchise_admin: [
    'identity.session.view',
    'identity.user.manage',
    'identity.role.manage',
    'identity.security.manage',
    'identity.approval.review',
    'platform.diagnostics.use',
    // M03 (UC-036..045)
    'org.config.view',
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
    // M04 (UC-046..065)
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
  ],
  branch_manager: [
    'identity.session.view',
    'identity.approval.review',
    'org.config.view',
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
  ],
  cashier: [
    'identity.session.view',
    'org.config.view',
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
    'sales.price.override',
    'sales.invoice.print',
    'sales.return',
    'pos.shift',
    'receipt.create',
  ],
  inventory_keeper: [
    'identity.session.view',
    'org.config.view',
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
  ],
  purchase_officer: [
    'identity.session.view',
    'org.config.view',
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
  ],
  accountant: [
    'identity.session.view',
    'org.config.view',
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
  ],
  hr_manager: ['identity.session.view', 'org.config.view', 'product.view'],
  field_officer: [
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
  ],
  auditor: [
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
  ],
};

export interface Subject {
  readonly userId: string;
  /** Tenant of the verified token. Null only for platform staff. */
  readonly tenantId: string | null;
  readonly roles: readonly string[];
  /** Branch ids the user is restricted to. Empty = all branches of the tenant. */
  readonly branchScope: readonly string[];
  /**
   * Permissions resolved SERVER-SIDE from the franchise's role assignments (M02). When present they are authoritative and the static role map is not
   * consulted; absent only for subjects with no directory entry yet (transitional, CR-025) and for platform staff.
   */
  readonly permissions?: readonly string[];
  /** The user's id in the franchise directory (identity.user_account.id). `userId` is the token subject (the IdP's id); the two differ. Set when the subject has a directory entry. */
  readonly directoryUserId?: string;
}
export interface Resource {
  readonly tenantId?: string | null;
  readonly branchId?: string | null;
}
export interface Decision {
  allow: boolean;
  reason: string;
}

const PLATFORM_ROLES = new Set(['platform_admin', 'platform_support']);
const deny = (reason: string): Decision => ({ allow: false, reason });

/**
 * decide(): the single place that answers "may this subject do this?". Order of checks matters:
 *  1) the permission must be granted by one of the subject's roles (default deny);
 *  2) tenant boundary: tenant users may only touch their own tenant; platform staff may only use `platform.*` permissions across tenants;
 *  3) branch scope: a branch-restricted user may only touch their branches.
 */
export function decide(subject: Subject, permission: Permission, resource: Resource = {}, rolePermissions = ROLE_PERMISSIONS): Decision {
  const granted = subject.permissions ? subject.permissions.includes(permission) : subject.roles.some((r) => rolePermissions[r]?.includes(permission));
  if (!granted) return deny(`permission ${permission} is not granted to roles [${subject.roles.join(', ')}]`);

  const isPlatform = subject.roles.some((r) => PLATFORM_ROLES.has(r));
  // Mixed scope is never valid: a platform operator acts in PLATFORM scope only; a tenant-bound token must not carry platform roles (UC spec §2).
  if (isPlatform && subject.tenantId !== null) return deny('mixed scope: platform roles cannot be used with a tenant-bound token');
  if (isPlatform && subject.tenantId === null) {
    if (!permission.startsWith('platform.')) return deny('platform staff may only use platform.* permissions');
    return { allow: true, reason: 'platform permission' };
  }

  if (subject.tenantId === null) return deny('subject has no tenant');
  if (resource.tenantId && resource.tenantId !== subject.tenantId) return deny('resource belongs to another tenant');
  if (resource.branchId && subject.branchScope.length > 0 && !subject.branchScope.includes(resource.branchId))
    return deny("branch is outside the subject's scope");
  return { allow: true, reason: 'granted' };
}

/** Maker-checker (INV-07): the creator of a request can never approve it. */
export function assertNotSelfApproval(actorId: string, creatorId: string): Decision {
  return actorId === creatorId ? deny('requester cannot approve their own request') : { allow: true, reason: 'different approver' };
}
