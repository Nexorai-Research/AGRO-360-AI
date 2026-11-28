export interface ApiConfig {
  /** MESSAGE_PROVIDER: `mock` (development / demo only) or empty (messages stay QUEUED). */
  messageProvider: string;
  port: number;
  databaseUrl: string;
  /** Platform-scope database connection (role agro_platform). */
  platformDatabaseUrl: string;
  oidcIssuer: string;
  oidcAudience: string;
  oidcJwksUri: string;
  keycloak: { baseUrl: string; realm: string; adminUser: string; adminPassword: string } | null;
  /** 32-byte base64 key for KYC document encryption (M08 UC-146); null = KYC endpoints answer 503. */
  kycKey: string | null;
  crmScheduleMinutes: number;
  commsSecret: string | null;
  /** Signs M15 approval tokens (at least 32 characters); null = AI approve / execute answer 503 and nothing is executed. */
  aiSecret: string | null;
  /** Anthropic API key and model for the AI assistant; null = the assistant endpoint answers 503 and the web app uses its built-in rules. */
  assistant: {
    provider: 'api' | 'claude-cli';
    apiKey: string;
    model: string;
    baseUrl: string;
    cliPath: string;
    allowWrites: boolean;
    chatReceiptLimit: string | null;
  } | null;
  /** The forecast service for weather alerts (UC-257): WEATHER_PROVIDER=open-meteo (the default) or `none`; WEATHER_BASE_URL overrides the address. */
  weather: { provider: 'open-meteo'; baseUrl: string; timeoutMs: number } | null;
  /** The vision service for invoice / label / document reading (UC-266, UC-G09, UC-G10): VISION_PROVIDER=anthropic (the default when an assistant key exists) or `none`. Uses the assistant key. */
  vision: { provider: 'anthropic'; apiKey: string; model: string; baseUrl: string; timeoutMs: number } | null;
  /** M16 (INTEGRATION_SECRET, 32+ characters): derives webhook signing secrets and backup keys. Null = webhooks and backups answer 503 and their jobs do not run. */
  integrationSecret: string | null;
  /** Directory for backup files (BACKUP_DIR); null = no backup store, backups answer 503. */
  backupDir: string | null;
  /** ERROR_WEBHOOK_URL: unhandled server errors are posted here (small JSON, no personal data). Null = off. */
  errorWebhookUrl: string | null;
  /** METRICS_TOKEN (24+ characters): bearer token for GET /ops/metrics. Null = the route answers 404. */
  metricsToken: string | null;
  /** Development only (WEBHOOK_ALLOW_INTERNAL=true): webhooks may go to http:// and private addresses. */
  webhookAllowInternal: boolean;
  portalDevOtp: boolean;
  tokenRoleFallback: boolean;
  enforceMfa: boolean;
  docs: boolean;
  corsOrigins: string[];
}

/** All settings come from the environment (12-factor); defaults match the local docker stack only. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const host = env.PG_HOST ?? 'localhost';
  const port = env.PG_PORT ?? '5433';
  const db = env.PG_DATABASE ?? 'agro360';
  const user = env.PG_APP_USER ?? 'agro_app';
  const pass = env.PG_APP_PASSWORD ?? 'agro_app_dev';
  const platformUser = env.PG_PLATFORM_USER ?? 'agro_platform';
  const platformPass = env.PG_PLATFORM_PASSWORD ?? 'agro_platform_dev';
  const issuer = env.OIDC_ISSUER ?? 'http://localhost:8081/realms/agro360';
  // ASSISTANT_ALLOW_CHAT_WRITES=true lets the model ask for business writes (record_payment, add_customer). Default OFF: until server-side approval exists (WP-T3b) the browser's confirmation is the only human check.
  const allowWrites = env.ASSISTANT_ALLOW_CHAT_WRITES === 'true';
  // The owner's limit for one receipt recorded through chat (D-T3b-04): an amount with at most two decimals, else none, and none refuses every chat receipt.
  const chatReceiptLimit =
    env.ASSISTANT_CHAT_RECEIPT_LIMIT && /^\d{1,9}(\.\d{1,2})?$/.test(env.ASSISTANT_CHAT_RECEIPT_LIMIT.trim()) ? env.ASSISTANT_CHAT_RECEIPT_LIMIT.trim() : null;
  return {
    port: Number(env.API_PORT ?? 4000),
    databaseUrl: env.DATABASE_URL ?? `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}/${db}`,
    platformDatabaseUrl:
      env.PLATFORM_DATABASE_URL ?? `postgres://${encodeURIComponent(platformUser)}:${encodeURIComponent(platformPass)}@${host}:${port}/${db}`,
    oidcIssuer: issuer,
    oidcAudience: env.OIDC_AUDIENCE ?? 'agro360-api',
    oidcJwksUri: env.OIDC_JWKS_URI ?? `${issuer}/protocol/openid-connect/certs`,
    // IdP admin access is optional: without KEYCLOAK_ADMIN_PASSWORD the IdP-backed endpoints answer 503 instead of guessing credentials.
    keycloak: env.KEYCLOAK_ADMIN_PASSWORD
      ? {
          baseUrl: env.KEYCLOAK_URL ?? 'http://localhost:8081',
          realm: env.KEYCLOAK_REALM ?? 'agro360',
          adminUser: env.KEYCLOAK_ADMIN_USER ?? 'admin',
          adminPassword: env.KEYCLOAK_ADMIN_PASSWORD,
        }
      : null,
    // KYC documents are encrypted with this key (32 bytes, base64). Without it the KYC endpoints answer 503 instead of storing a plain file.
    kycKey: env.KYC_ENCRYPTION_KEY ?? null,
    // minutes between scheduled CRM passes (SLA sweep, greetings, queued messages); 0 = off
    crmScheduleMinutes: Math.max(0, Math.min(1440, Number(env.CRM_SCHEDULE_MINUTES ?? 0) || 0)),
    commsSecret: env.COMMS_SECRET ?? null,
    aiSecret: env.AI_APPROVAL_SECRET && env.AI_APPROVAL_SECRET.length >= 32 ? env.AI_APPROVAL_SECRET : null,
    integrationSecret: env.INTEGRATION_SECRET && env.INTEGRATION_SECRET.length >= 32 ? env.INTEGRATION_SECRET : null,
    errorWebhookUrl: env.ERROR_WEBHOOK_URL && /^https?:\/\//.test(env.ERROR_WEBHOOK_URL) ? env.ERROR_WEBHOOK_URL : null,
    metricsToken: env.METRICS_TOKEN && env.METRICS_TOKEN.length >= 24 ? env.METRICS_TOKEN : null,
    backupDir: env.BACKUP_DIR && env.BACKUP_DIR.trim() ? env.BACKUP_DIR.trim() : null,
    webhookAllowInternal: env.WEBHOOK_ALLOW_INTERNAL === 'true' && env.NODE_ENV !== 'production',
    // ASSISTANT_PROVIDER=claude-cli uses the Claude Code program on this machine (local development only; refused in production); otherwise ANTHROPIC_API_KEY is used.
    assistant:
      env.ASSISTANT_PROVIDER === 'claude-cli' && env.NODE_ENV !== 'production'
        ? {
            provider: 'claude-cli',
            apiKey: '',
            model: env.ASSISTANT_MODEL ?? '',
            baseUrl: '',
            cliPath: env.CLAUDE_CLI_PATH ?? 'claude',
            allowWrites,
            chatReceiptLimit,
          }
        : env.ANTHROPIC_API_KEY
          ? {
              provider: 'api',
              apiKey: env.ANTHROPIC_API_KEY,
              model: env.ASSISTANT_MODEL ?? 'claude-sonnet-5-5',
              baseUrl: env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
              cliPath: '',
              allowWrites,
              chatReceiptLimit,
            }
          : null,
    vision:
      env.VISION_PROVIDER === 'none' || !env.ANTHROPIC_API_KEY || env.ASSISTANT_PROVIDER === 'claude-cli'
        ? null
        : {
            provider: 'anthropic',
            apiKey: env.ANTHROPIC_API_KEY,
            model: env.VISION_MODEL ?? env.ASSISTANT_MODEL ?? 'claude-sonnet-5-5',
            baseUrl: env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
            timeoutMs: 60_000,
          },
    weather:
      env.WEATHER_PROVIDER === 'none' ? null : { provider: 'open-meteo', baseUrl: env.WEATHER_BASE_URL ?? 'https://api.open-meteo.com', timeoutMs: 8000 },
    // the messaging provider: `mock` (development / demo, refused in production) or empty (messages stay QUEUED); a real gateway is added as another adapter
    messageProvider: env.MESSAGE_PROVIDER ?? '',
    // development convenience only (returns the portal sign-in code in the response); ignored in production
    portalDevOtp: env.PORTAL_DEV_OTP === 'true' && env.NODE_ENV !== 'production',
    tokenRoleFallback: env.IDENTITY_TOKEN_ROLE_FALLBACK === 'true',
    // refuse single-factor sign-ins for the roles the franchise policy lists (needs Keycloak to issue acr >= 2 after the authenticator step)
    enforceMfa: env.ENFORCE_MFA === 'true',
    // the OpenAPI document and Swagger UI list every endpoint; they are served only when asked for
    docs: env.API_DOCS === 'true',
    // Local development serves the web app on 5173; production must list its own origins explicitly (CORS_ORIGINS, comma separated).
    corsOrigins: (env.CORS_ORIGINS ?? (env.NODE_ENV === 'production' ? '' : 'http://localhost:5173'))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}
