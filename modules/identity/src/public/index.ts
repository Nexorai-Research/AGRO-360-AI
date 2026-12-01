// Public surface of M02 Identity, Access & Security. Other modules and the API import ONLY from here (#identity).
// Ports: access resolution (permissions + branch scope for the request gate), role limits and approvals (called by domain services), the system-role
// provisioner (registered in M01's ProvisionerRegistry) and the BranchDirectory port (implemented by M03).

export { resolveSubjectAccess, identityProvisioner, OPT_IN_PERMISSIONS } from '../application/access.ts';
export type { BranchDirectory, SubjectAccess } from '../application/access.ts';
export {
  createFirstAdmin,
  findPrimaryAdmin,
  createUser,
  updateUser,
  deactivateUser,
  reactivateUser,
  linkIdentity,
  getUser,
  listUsers,
  getIdpSubject,
} from '../application/users.ts';
export type { UserView, Deps as UserDeps } from '../application/users.ts';
export { getUserAccess, setUserAccess, deactivateOwnAccount, findOwnerAccount } from '../application/user-access.ts';
export type { UserAccessView } from '../application/user-access.ts';
export { listRoles, listPermissions, createRole, renameRole, deleteRole, setRolePermissions, setRoleLimits, getEffectiveLimit } from '../application/roles.ts';
export type { RoleView } from '../application/roles.ts';
export { requestApproval, decideApproval, getApproval, listApprovals } from '../application/approvals.ts';
export type { ApprovalView, ApprovalRequestInput } from '../application/approvals.ts';
export { SYSTEM_ROLES, LIMIT_KEYS } from '../domain/identity.ts';
export type { LimitKey } from '../domain/identity.ts';

// ---- completion slice: IdP port, profile, security policy, devices, security events / incidents ----
export { handleIdentityEvent, idpUsername } from '../application/idp.ts';
export type { IdentityProvider, IdpSession, OutboxEnvelope } from '../application/idp.ts';
export { getPreferences, updatePreferences, getSecurityPolicy, updateSecurityPolicy } from '../application/profile.ts';
export type { Preferences, SecurityPolicy } from '../application/profile.ts';
export { registerDevice, listDevices, revokeDevice, setDevicePermissions, verifyDevice } from '../application/devices.ts';
export type { DeviceView, DeviceCheck } from '../application/devices.ts';
export {
  recordSecurityEvent,
  listSecurityEvents,
  listAuditEvents,
  createIncident,
  getIncident,
  listIncidents,
  transitionIncident,
  assignIncident,
  addIncidentNote,
  maskIp,
  RULES as ANOMALY_RULES,
} from '../application/security.ts';
export type { IncidentView, SecurityEventView } from '../application/security.ts';
export { isActiveUser } from '../application/directory.ts';
export { openSecurityIncidents } from '../application/ai-feeds.ts';
export type { OpenSecurityIncident } from '../application/ai-feeds.ts';
