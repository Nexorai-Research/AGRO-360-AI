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
export const KYC_CIPHER = 'KYC_CIPHER';
export const COMMS_SECRET = 'COMMS_SECRET';
export const AI_SECRET = 'AI_SECRET';
export const ASSISTANT_CONFIG = 'ASSISTANT_CONFIG';
export const VOICE_CONFIG = 'VOICE_CONFIG';
export const WEATHER_PROVIDER = 'WEATHER_PROVIDER'; // the forecast service of UC-257 (a WeatherProvider, or null when none is configured)
export const MESSAGE_SENDER = 'MESSAGE_SENDER';
export const PORTAL_DEV_OTP = 'PORTAL_DEV_OTP';
export const ENFORCE_MFA = 'ENFORCE_MFA'; // refuse single-factor sign-ins for the roles the franchise's security policy lists
export const VISION_PROVIDER = 'VISION_PROVIDER'; // the vision service of UC-266 / UC-G09 / UC-G10 (a VisionProvider, or null when none is configured)
export const SHELF_VISION = 'SHELF_VISION'; // the photo reader of UC-G16 (a ShelfVision, or null when none is configured)

export const AGRO_VISION = 'AGRO_VISION'; // the photo service of the crop doctor, UC-254 (an AgroVisionPort, or null when none is configured)
export const INTEGRATION_RUNTIME = 'INTEGRATION_RUNTIME'; // M16: webhook sender and secret, backup store (an IntegrationRuntime, or null when INTEGRATION_SECRET is not set)
export const METRICS_TOKEN = 'METRICS_TOKEN'; // bearer token for GET /ops/metrics (null = the route answers 404)
export const TELEMETRY = 'TELEMETRY'; // the application observability recorder (apps/api/src/telemetry.ts)
