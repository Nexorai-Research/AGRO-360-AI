#!/usr/bin/env bash
# Runs ON the server after the new code has been unpacked into $APP_DIR. Idempotent; used by the GitHub Actions deploy and by hand.
#
# Zero-downtime (blue/green on one host):
#   1. build the new image and start the app in the IDLE slot (blue <-> green), next to the slot that is serving users
#   2. check (read-only) the migration status, then health-check the idle slot. NO migration or seed is run here.
#   3. point Caddy at it (graceful `caddy reload`, no dropped connections) and smoke-test through the public URL
#   4. stop the old slot (it finishes in-flight requests first)
# Any failure before step 4 rolls back: Caddy keeps/returns to the old slot, the half-started new slot is removed, and this script exits non-zero.
# db, redis and keycloak are never restarted. Migrations therefore must be backward compatible with the previous release (expand, then contract in a later release).
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/agro360}"
cd "$APP_DIR"

exec 9>"$APP_DIR/.deploy.lock"
flock -n 9 || { echo "another deploy is running" >&2; exit 1; }

dc() { docker compose --env-file "$APP_DIR/.env" -f infra/aws/compose.yml "$@"; }
log() { echo "[deploy] $*"; }

# KYC files and bank numbers are sealed with this key. Made once and kept: a new key could not read what the old one sealed.
if ! grep -q '^KYC_ENCRYPTION_KEY=.' "$APP_DIR/.env" 2>/dev/null; then
  sed -i '/^KYC_ENCRYPTION_KEY=$/d' "$APP_DIR/.env" 2>/dev/null || true
  echo "KYC_ENCRYPTION_KEY=$(openssl rand -base64 32)" >> "$APP_DIR/.env"
fi
set -a; . "$APP_DIR/.env"; set +a
export PUBLIC_HOST="${PUBLIC_URL#https://}" # unchanged: an http:// URL stays a scheme-qualified Caddy site address
grep -q ^PUBLIC_HOST= "$APP_DIR/.env" || echo "PUBLIC_HOST=$PUBLIC_HOST" >> "$APP_DIR/.env"
cat > infra/aws/web-config.js <<JS
export const config = {
  apiBase: '${PUBLIC_URL}/api/v1',
  issuer: '${PUBLIC_URL}/realms/agro360',
  clientId: 'agro360-web',
  redirectUri: \`\${location.origin}/\`,
};
JS

# ---- which slot is live? ("legacy" = the pre-blue/green containers api/worker/web, which use the blue ports; handled once, on the first run of this script) ----
STATE="$APP_DIR/.active-slot"
ACTIVE="$(cat "$STATE" 2>/dev/null || echo legacy)"
if [ "$ACTIVE" = blue ]; then TARGET=green; elif [ "$ACTIVE" = green ]; then TARGET=blue; else TARGET=green; fi
api_port() { case "$1" in green) echo 4100 ;; *) echo 4000 ;; esac; }
web_port() { case "$1" in green) echo 5273 ;; *) echo 5173 ;; esac; }
log "live slot: $ACTIVE -> deploying to: $TARGET"

# Written IN PLACE (same inode) because the file is bind-mounted into the Caddy container.
write_upstreams() {
  cat > infra/aws/upstreams.caddy <<CADDY
(api_upstream) {
	reverse_proxy /api/* localhost:$(api_port "$1")
}
(web_upstream) {
	reverse_proxy localhost:$(web_port "$1")
}
CADDY
}
# Retries: right after Caddy is (re)created its admin API needs a moment before it accepts a reload.
reload_caddy() {
  for i in $(seq 1 20); do
    dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 && return 0
    sleep 2
  done
  dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile # last try, shows the error
}
write_upstreams "$ACTIVE" # must exist before Caddy starts (a missing bind-mount source would become a directory)

drop_target() { dc rm -sf "api-$TARGET" "worker-$TARGET" "web-$TARGET" >/dev/null 2>&1 || true; }
rollback() {
  log "FAILED: $1 - rolling back, the $ACTIVE slot keeps serving"
  write_upstreams "$ACTIVE"; reload_caddy || true
  for s in api worker web; do dc logs --tail 40 "$s-$TARGET" 2>&1 || true; done
  drop_target
  exit 1
}

drop_target # leftovers of a failed earlier deploy
dc build "api-$TARGET"
dc up -d db redis keycloak
echo "waiting for db and keycloak..."
for i in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' agro360-db-1 2>/dev/null)" = healthy ] &&
    [ "$(docker inspect -f '{{.State.Health.Status}}' agro360-keycloak-1 2>/dev/null)" = healthy ] && break
  sleep 5
done

# A deploy changes the APPLICATION only. It never applies a migration, never seeds, never inserts demo data and never sets a database password (WP-T3b deployment safety, finding D1 to D5).
# Schema changes are a separate, approved operation: scripts/ops/migrate-approved.ts with a signed-off manifest (docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md).
# Here the database is only LOOKED AT (read-only): a recorded migration whose file changed is a stop (exit 2); pending files are reported, not applied (exit 3 is normal: the new code runs first,
# the approved migration follows it, so the new code must work on the old schema and the old code on the new one).
export TARGET_SLOT="$TARGET"
if grep -q '^MIGRATION_DATABASE_URL=' "$APP_DIR/.env" 2>/dev/null; then
  mig_rc=0
  dc run --rm tools node scripts/ops/migrate-approved.ts --status || mig_rc=$?
  case "$mig_rc" in
    0) log "migration status: nothing pending" ;;
    3) log "NOTICE: migrations are pending and were NOT applied; they need an approved manifest (see docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md)" ;;
    *) rollback "migration status reports a problem (exit $mig_rc): an applied migration changed, or the database could not be checked" ;;
  esac
else
  log "NOTICE: migration status NOT CHECKED (MIGRATION_DATABASE_URL is not set in $APP_DIR/.env); no migration is applied by this script either way"
fi
dc run --rm tools node scripts/env/keycloak-bootstrap.ts || rollback "keycloak-bootstrap"

# ---- start the new slot next to the live one and wait until it is healthy ----
dc up -d "api-$TARGET" "worker-$TARGET" "web-$TARGET"
API="http://localhost:$(api_port "$TARGET")"; WEB="http://localhost:$(web_port "$TARGET")"
ok=0
for i in $(seq 1 40); do
  if curl -fsS -m 3 "$API/api/v1/health/ready" >/dev/null 2>&1 && curl -fsS -m 3 "$WEB/" >/dev/null 2>&1; then ok=1; break; fi
  sleep 3
done
[ "$ok" = 1 ] || rollback "new api/web did not become healthy within 2 minutes"
sleep 5 # the worker has no port: it must still be up (not crash-looping) after a few seconds
for s in api worker web; do
  [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$(dc ps -q "$s-$TARGET")")" = "true 0" ] || rollback "$s-$TARGET is not running cleanly"
done

# ---- switch traffic ----
dc up -d caddy # no-op normally; recreates Caddy once if its definition changed (first run of the blue/green layout)
write_upstreams "$TARGET"
reload_caddy || rollback "caddy reload"

# ---- verify through the real public path (Caddy -> new slot) ----
case "$PUBLIC_URL" in https://*) port=443 ;; *) port=80 ;; esac
smoke() { curl -fsS -m 5 --resolve "${PUBLIC_URL#*://}:${port}:127.0.0.1" "$PUBLIC_URL$1" >/dev/null; }
ok=0
for i in $(seq 1 10); do
  if smoke /api/v1/health/ready && smoke /; then ok=1; break; fi
  sleep 3
done
[ "$ok" = 1 ] || rollback "public smoke test failed after the switch"

# ---- commit: remember the live slot, retire the old one ----
echo "$TARGET" > "$STATE"
log "traffic is on $TARGET; retiring $ACTIVE"
sleep 10 # lets requests that were already in flight on the old slot finish
if [ "$ACTIVE" = legacy ]; then
  docker rm -f agro360-api-1 agro360-worker-1 agro360-web-1 >/dev/null 2>&1 || true
else
  dc stop -t 30 "api-$ACTIVE" "worker-$ACTIVE" "web-$ACTIVE" && dc rm -f "api-$ACTIVE" "worker-$ACTIVE" "web-$ACTIVE" >/dev/null
fi
docker image prune -f >/dev/null
echo "deployed ($TARGET): $(grep PUBLIC_URL .env)"
