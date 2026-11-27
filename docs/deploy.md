# Deployment (EC2 test server): zero-downtime, started by hand

## How a deploy is started

The GitHub Actions workflows (`ci`, `post-merge-tests`, `deploy`) have been removed from this repository, so **nothing deploys automatically any more**. A deploy is started by hand: copy the code to `/opt/agro360` on the server and run `bash /opt/agro360/infra/aws/deploy.sh`.

- Only one deploy runs at a time (a `flock` on the server).

## How the site stays up (blue/green on one host)

The app (api + worker + web) runs in two slots, **blue** (api 4000, web 5173) and **green** (api 4100, web 5273). `db`, `redis` and `keycloak` are shared and never restarted.

1. Build the new image and start it in the **idle** slot while the live slot keeps serving users.
2. Check the migration status **read-only** (`migrate-approved.ts --status`, only if `MIGRATION_DATABASE_URL` is in the server `.env`) and run the Keycloak bootstrap. **A deploy no longer applies migrations, seeds data or sets database passwords** (WP-T3b deployment safety): a recorded migration whose file changed stops the deploy; pending migrations are reported and left for the separate approved operation (`docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md`). The server `.env` must now define `PG_APP_PASSWORD`, `PG_PLATFORM_PASSWORD`, `PG_RELAY_PASSWORD` and `PG_SUPERUSER_PASSWORD` (the current values; nothing here sets or changes them).
3. Wait until the idle slot answers `/api/v1/health/ready` and the web server answers `/`; the worker must be running without restarts.
4. Write `infra/aws/upstreams.caddy` for the new slot and run `caddy reload` (graceful, no dropped connections).
5. Smoke-test through the real public URL.
6. Stop the old slot (30 s grace, so in-flight requests finish). The live slot is remembered in `/opt/agro360/.active-slot`.

**Rollback is automatic.** A failure in steps 1 to 5 leaves Caddy on the old slot, removes the half-started new slot, prints the container logs, and exits with an error (the old version is still live).

The first run after this change migrates from the old single-slot layout ("legacy") without downtime; Caddy is recreated once on that run (about a second).

## Rules for developers

- **Migrations must be backward compatible with the previous release** (the old code keeps running against the new schema for a short time). Add columns/tables first; remove or rename in a _later_ release (expand, then contract).
- During the overlap (about 1 to 2 minutes) two copies of the worker and the API's CRM scheduler run. The outbox relay is safe (`FOR UPDATE SKIP LOCKED`, idempotent job ids); keep scheduled jobs idempotent as well.
- The server (t3.small) has 2 GB RAM plus 2 GB swap and about 5 GB free disk; both slots (and both images) exist only during the overlap. Watch `free -m` and `df -h /` if deploys get slow or fail.

## GitHub settings (repository admin)

No workflow runs on GitHub now. If the branch rule for `main` still requires the status check **Gate: unit tests**, remove that requirement (Settings, Branches), because the check no longer exists and merges would stay blocked. The repository secrets `EC2_HOST`, `EC2_SSH_KEY` and `SLACK_WEBHOOK_URL` are no longer used by anything in the repository.

## Limits

Deploys are zero-downtime, but the server itself is a single EC2 instance: an instance crash or reboot still takes the site down. Removing that needs a second instance behind a load balancer.

## Debugging on the server

```bash
cat /opt/agro360/.active-slot                      # blue | green
docker compose --env-file /opt/agro360/.env -f /opt/agro360/infra/aws/compose.yml ps
cat /opt/agro360/infra/aws/upstreams.caddy         # where Caddy sends traffic
bash /opt/agro360/infra/aws/deploy.sh              # redeploy by hand
```

## Resilience (AWS, region ap-south-1, instance `i-087a5e68a4a003298`)

| What                     | Setup                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Hardware failure         | CloudWatch alarm `agro360-test-auto-recover` recovers the instance (same IP, same disk)                            |
| OS hang                  | CloudWatch alarm `agro360-test-auto-reboot` reboots the instance                                                   |
| Alerts                   | SNS topic `agro360-alerts` (email subscribers must confirm the subscription once)                                  |
| Backups                  | DLM policy `policy-0eb45edcd433625ad`: daily EBS snapshot at 21:00 UTC, keep 7 (volume tag `Backup=agro360-daily`) |
| Site back after a reboot | Docker is enabled at boot and every container has `restart: unless-stopped`                                        |

Expect a few minutes of downtime on a hardware failure or reboot (not zero). Restore: create a volume from the latest snapshot and attach it to a new instance. A real zero-downtime setup (two instances, a load balancer, a managed database) is a separate, more expensive step.

## Secure storage for bank and ID numbers

Staff bank account numbers, ID proof numbers, customer KYC files and bank-account ledgers are sealed with one key, `KYC_ENCRYPTION_KEY` (32 random bytes, base64: `openssl rand -base64 32`). It must be set in the API's environment on every server. Without it the API answers `BANK_NOT_CONFIGURED` (HTTP 503) when someone saves a bank account number, and the New employee form shows that the number cannot be saved yet. The rest of the employee can still be saved. Keep the key in the server's secret store, never in the repository, and do not change it later: numbers sealed with the old key cannot be read with a new one. `GET /hr/settings` reports `secureStorage: true|false` so the screen can tell before anyone fills the form.
