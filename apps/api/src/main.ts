import { openMeteoProvider } from './weather-provider.ts';
import { anthropicShelfVision } from './shelf-vision.ts';
import { anthropicVisionProvider } from './vision-provider.ts';
import { Pool } from '#db';
import { log, startTracing } from '#observability';
import { KeycloakAdmin } from '#keycloak';
import { createApp } from './app.ts';
import { messageSenderFromEnv } from '#comms';
import { loadConfig } from './config.ts';
import { startCrmScheduler } from './scheduler.ts';
import type { IntegrationRuntime } from './scheduler.ts';
import { fetchSender, fileBackupStore } from './integration-runtime.ts';
import { configureErrorSink } from './error-sink.ts';
import { ASSISTANT_INTEGRITY_CHECKS } from '#ai';

// Optional file holding only the AI assistant key (ANTHROPIC_API_KEY=...), git-ignored; real environment variables win over it.
try {
  process.loadEnvFile('.env.assistant');
} catch {
  /* no file: the assistant keeps its built-in basic mode */
}
const cfg = loadConfig();
configureErrorSink(cfg.errorWebhookUrl);
const tracing = startTracing('agro360-api');
const pool = new Pool({ connectionString: cfg.databaseUrl, max: 10 });
const platformPool = new Pool({ connectionString: cfg.platformDatabaseUrl, max: 4 });
const messageSender = messageSenderFromEnv(cfg.messageProvider, process.env.NODE_ENV);
const weatherProvider = cfg.weather ? openMeteoProvider(cfg.weather) : null;
const shelfVision = cfg.assistant ? anthropicShelfVision(cfg.assistant) : null;
// M16: webhooks and backups exist only when the server has a secret to derive their keys from; without it they answer 503 and their jobs stay off (nothing is faked).
const integration: IntegrationRuntime | null = cfg.integrationSecret
  ? {
      webhooks: { secret: cfg.integrationSecret, allowInsecure: cfg.webhookAllowInternal, sender: fetchSender(cfg.webhookAllowInternal) },
      backups: { secret: cfg.integrationSecret, store: cfg.backupDir ? fileBackupStore(cfg.backupDir) : null },
      messageSender,
      weather: weatherProvider,
      // WP-T3b monitoring consumer: EXECUTED assistant proposals without their execute_ok event become CRITICAL integrity findings (and so the existing integrity alert)
      extraChecks: [...ASSISTANT_INTEGRITY_CHECKS],
    }
  : null;
const app = await createApp({
  ...(integration ? { integration } : {}),
  ...(cfg.metricsToken ? { metricsToken: cfg.metricsToken } : {}),
  ...(messageSender ? { messageSender } : {}),
  pool,
  platformPool,
  tokenRoleFallback: cfg.tokenRoleFallback,
  enforceMfa: cfg.enforceMfa,
  docs: cfg.docs,
  corsOrigins: cfg.corsOrigins,
  ...(cfg.kycKey ? { kycKey: cfg.kycKey } : {}),
  ...(cfg.commsSecret ? { commsSecret: cfg.commsSecret } : {}),
  ...(cfg.aiSecret ? { aiSecret: cfg.aiSecret } : {}),
  ...(cfg.assistant ? { assistant: cfg.assistant } : {}),
  ...(weatherProvider ? { weather: weatherProvider } : {}),
  ...(shelfVision ? { shelfVision } : {}),
  ...(cfg.vision ? { vision: anthropicVisionProvider(cfg.vision) } : {}),
  portalDevOtp: cfg.portalDevOtp,
  ...(cfg.keycloak ? { idp: new KeycloakAdmin(cfg.keycloak) } : {}),
  auth: { issuer: cfg.oidcIssuer, audience: cfg.oidcAudience, jwksUri: cfg.oidcJwksUri },
});
await app.listen(cfg.port);
log('info', 'api listening', { port: cfg.port });
const stopScheduler =
  cfg.crmScheduleMinutes > 0 ? startCrmScheduler(pool, platformPool, messageSender, cfg.crmScheduleMinutes, weatherProvider, integration) : () => {};
if (cfg.crmScheduleMinutes > 0) log('info', 'crm scheduler on', { everyMinutes: cfg.crmScheduleMinutes });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    stopScheduler();
    await app.close();
    await pool.end();
    await platformPool.end();
    await tracing.shutdown();
    process.exit(0);
  });
}
