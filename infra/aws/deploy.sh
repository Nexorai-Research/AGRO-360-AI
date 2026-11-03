#!/usr/bin/env bash
# Runs ON the server after the new code has been unpacked into $APP_DIR. Idempotent; used by the GitHub Actions deploy and by hand.
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/agro360}"
cd "$APP_DIR"
dc() { docker compose --env-file "$APP_DIR/.env" -f infra/aws/compose.yml "$@"; }

set -a; . "$APP_DIR/.env"; set +a
export PUBLIC_HOST="${PUBLIC_URL#https://}"
grep -q ^PUBLIC_HOST= "$APP_DIR/.env" || echo "PUBLIC_HOST=$PUBLIC_HOST" >> "$APP_DIR/.env"
cat > infra/aws/web-config.js <<JS
export const config = {
  apiBase: '${PUBLIC_URL}/api/v1',
  issuer: '${PUBLIC_URL}/realms/agro360',
  clientId: 'agro360-web',
  redirectUri: \`\${location.origin}/\`,
};
JS

dc build api
dc up -d db redis keycloak
echo "waiting for db and keycloak..."
for i in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' agro360-db-1 2>/dev/null)" = healthy ] &&
    [ "$(docker inspect -f '{{.State.Health.Status}}' agro360-keycloak-1 2>/dev/null)" = healthy ] && break
  sleep 5
done

# Schema + demo data + Keycloak realm. All idempotent (the test environment uses the repo's dev seed data).
dc run --rm tools node scripts/env/seed-dev.ts
dc run --rm tools node scripts/env/keycloak-bootstrap.ts
dc run --rm tools node scripts/env/seed-directory.ts

dc up -d --force-recreate api worker web caddy
docker image prune -f >/dev/null
echo "deployed: $(grep PUBLIC_URL .env)"
