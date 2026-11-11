// Shared, deterministic DEV-ONLY constants for the local environment (seed data, Keycloak users, doctor checks).
// Nothing here is a secret that protects real data; production uses separate configuration and credentials.

/** Deterministic UUID builder (UUIDv7-shaped) so seeded ids are stable across machines. */
export const u = (n: number): string => `01930000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

export interface DevTenant {
  code: string;
  name: string;
  tenant: string;
  branch: string;
  warehouse: string;
  uom: string;
  sku: string;
  batchOld: string;
  batchNew: string;
  period: string;
  series: string;
}
const tenant = (code: string, name: string, base: number): DevTenant => ({
  code,
  name,
  tenant: u(base),
  branch: u(base + 1),
  warehouse: u(base + 2),
  uom: u(base + 3),
  sku: u(base + 4),
  batchOld: u(base + 5),
  batchNew: u(base + 6),
  period: u(base + 7),
  series: u(base + 8),
});
export const TENANT_A = tenant('demo-a', 'Demo Agro Traders', 0xa0);
export const TENANT_B = tenant('demo-b', 'Other Agro Shop', 0xb0);
export const TENANTS = [TENANT_A, TENANT_B];

export const PG = {
  adminUrl: process.env.PG_DEV_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/agro360',
  host: 'localhost',
  port: 5433,
  database: 'agro360',
  appUser: 'agro_app',
  appPassword: 'agro_app_dev',
  relayUser: 'agro_relay',
  relayPassword: 'agro_relay_dev',
  platformUser: 'agro_platform',
  platformPassword: 'agro_platform_dev',
};
export const REDIS = { host: 'localhost', port: 6380 };
export const S3 = { url: 'http://localhost:9000', buckets: ['agro360-documents', 'agro360-exports', 'agro360-ai-artefacts'] };
export const MAILPIT = { smtpPort: 1025, api: 'http://localhost:8025' };
export const JAEGER = { ui: 'http://localhost:16686', otlpHttp: 'http://localhost:4318', otlpGrpc: 'localhost:4317' };

export const KEYCLOAK = {
  baseUrl: process.env.KC_URL ?? 'http://localhost:8081',
  realm: 'agro360',
  adminUser: process.env.KC_ADMIN_USER ?? 'admin',
  adminPassword: process.env.KC_ADMIN_PASSWORD ?? 'admin',
  webClient: 'agro360-web',
  apiClient: 'agro360-api',
};

/** Role keys follow the approved naming ruling (snake_case in code; V1 actor codes in documents). */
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

export const DEV_PASSWORD = 'Agro360#dev';
export interface DevUser {
  username: string;
  email: string;
  first: string;
  last: string;
  roles: string[];
  tenant: string | null;
  branches: string[];
}
export const DEV_USERS: DevUser[] = [
  {
    username: 'platform.admin',
    email: 'platform.admin@agro360.local',
    first: 'Platform',
    last: 'Admin',
    roles: ['platform_admin'],
    tenant: null,
    branches: [],
  },
  { username: 'a.owner', email: 'owner@demo-a.agro360.local', first: 'Asha', last: 'Owner', roles: ['franchise_admin'], tenant: TENANT_A.tenant, branches: [] },
  {
    username: 'a.manager',
    email: 'manager@demo-a.agro360.local',
    first: 'Mahesh',
    last: 'Manager',
    roles: ['branch_manager'],
    tenant: TENANT_A.tenant,
    branches: [TENANT_A.branch],
  },
  {
    username: 'a.cashier',
    email: 'cashier@demo-a.agro360.local',
    first: 'Chitra',
    last: 'Cashier',
    roles: ['cashier'],
    tenant: TENANT_A.tenant,
    branches: [TENANT_A.branch],
  },
  {
    username: 'a.keeper',
    email: 'keeper@demo-a.agro360.local',
    first: 'Kiran',
    last: 'Keeper',
    roles: ['inventory_keeper'],
    tenant: TENANT_A.tenant,
    branches: [TENANT_A.branch],
  },
  {
    username: 'a.accountant',
    email: 'accountant@demo-a.agro360.local',
    first: 'Anil',
    last: 'Accountant',
    roles: ['accountant'],
    tenant: TENANT_A.tenant,
    branches: [],
  },
  {
    username: 'b.owner',
    email: 'owner@demo-b.agro360.local',
    first: 'Bhaskar',
    last: 'Owner',
    roles: ['franchise_admin'],
    tenant: TENANT_B.tenant,
    branches: [],
  },
  {
    username: 'b.cashier',
    email: 'cashier@demo-b.agro360.local',
    first: 'Bina',
    last: 'Cashier',
    roles: ['cashier'],
    tenant: TENANT_B.tenant,
    branches: [TENANT_B.branch],
  },
];
