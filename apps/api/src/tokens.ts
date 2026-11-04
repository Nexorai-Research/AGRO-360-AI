// Dependency-injection tokens shared by the API shell. Kept in one file so guards, filters and controllers never import each other just for a token.
export const PG_POOL = 'PG_POOL'; // agro_app (tenant scope, RLS)
export const PLATFORM_POOL = 'PLATFORM_POOL'; // agro_platform (platform scope)
export const PROVISIONERS = 'PROVISIONER_REGISTRY';
export const TENANT_GATE = 'TENANT_GATE';
export const ACCESS_RESOLVER = 'ACCESS_RESOLVER';
export const BRANCH_DIRECTORY = 'BRANCH_DIRECTORY';
export const IDP = 'IDENTITY_PROVIDER';
export const STOCK_PROBE = 'STOCK_PROBE';
export const LEDGER_DIRECTORY = 'LEDGER_DIRECTORY';
export const USER_DIRECTORY = 'USER_DIRECTORY';
export const SKU_ACTIVITY_PROBE = 'SKU_ACTIVITY_PROBE';
export const SKU_LIMIT = 'SKU_LIMIT';
export const TOKEN_ROLE_FALLBACK = 'TOKEN_ROLE_FALLBACK';
export const PROCUREMENT_DEPS = 'PROCUREMENT_DEPS';
export const SALES_DEPS = 'SALES_DEPS';
