# Production hardening runbook (QA items 1, 2, 3, 5, 15, 16)

These are settings of the running system, so they are applied on the server, not by a code change. Every step has a check.

## 1. Keycloak realm (items 1, 2, 15)

```
APP_ENV=production PUBLIC_URL=https://<your-host> KC_URL=https://<keycloak> \
KC_ADMIN_USER=<admin> KC_ADMIN_PASSWORD=<admin password> npm run env:keycloak
npm run env:prod-check   # same KC_* values; exits 1 if anything is left
```

The bootstrap in production mode: turns Direct Access Grants off on the web client, replaces the redirect list with `PUBLIC_URL` only, and disables every development user (their published password is replaced by a random one). It refuses to run without `PUBLIC_URL` and `KC_ADMIN_PASSWORD`. Never run it in production mode against a development machine: the test scripts use the password grant.

The real owner's password must also be changed by an administrator in Keycloak.

## 2. API switches (items 3, 5)

| Setting       | Production value                                       |
| ------------- | ------------------------------------------------------ |
| `API_DOCS`    | unset (OpenAPI and Swagger are off)                    |
| `ENFORCE_MFA` | `true` (and Keycloak must issue `acr` 2 after the OTP) |

## 3. QA fixtures (item 16)

Test records belong in their own franchise (tenant), never in the demo one. Create a separate "QA" franchise for the testers and remove the fixtures from the demo franchise through the application (cancel or archive), so the audit trail stays intact.
