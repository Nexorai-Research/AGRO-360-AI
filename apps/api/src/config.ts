export interface ApiConfig {
  port: number;
  databaseUrl: string;
  oidcIssuer: string;
  oidcAudience: string;
  oidcJwksUri: string;
}

/** All settings come from the environment (12-factor); defaults match the local docker stack only. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const host = env.PG_HOST ?? 'localhost';
  const port = env.PG_PORT ?? '5433';
  const db = env.PG_DATABASE ?? 'agro360';
  const user = env.PG_APP_USER ?? 'agro_app';
  const pass = env.PG_APP_PASSWORD ?? 'agro_app_dev';
  const issuer = env.OIDC_ISSUER ?? 'http://localhost:8081/realms/agro360';
  return {
    port: Number(env.API_PORT ?? 4000),
    databaseUrl: env.DATABASE_URL ?? `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}/${db}`,
    oidcIssuer: issuer,
    oidcAudience: env.OIDC_AUDIENCE ?? 'agro360-api',
    oidcJwksUri: env.OIDC_JWKS_URI ?? `${issuer}/protocol/openid-connect/certs`,
  };
}
