# apps/mobile

Capacitor (7.6.10) Android shell that loads the hosted `apps/web` PWA. Not a root workspace; own `package.json`.

## Prerequisites (owner installs)

JDK 21 (Capacitor 7 needs 17+), Android Studio or the Android SDK command-line tools (platform 35 + build-tools), `ANDROID_HOME` set, Node 22+.

## Commands

```
cd apps/mobile
npm install
# dev: emulator reaching the dev web server (npm run web:dev on the host) over http
AGRO360_DEV=1 npx cap add android      # PowerShell: $env:AGRO360_DEV='1'; npx cap add android
# release-like: AGRO360_SERVER_URL=https://<real host> npx cap sync android
# then merge android-overlay/AndroidManifest.snippets.xml into android/app/src/main/AndroidManifest.xml
npx cap sync android
npx cap open android                   # run from Android Studio
```

Helper test (from repo root): `node --import ./scripts/dev/register.mjs --test apps/mobile/test/deep-link.test.ts`

## Notes

- Sign-in (Keycloak OIDC) uses `apps/web/src/config.js` redirectUri; the Keycloak client must allow the `server.url` origin, and API `CORS_ORIGINS` must include it.
- Links: `src/deep-link.mjs` maps `agro360://ask?q=..` to `<web>/?ask=..`. Handing the link to the page needs a small `@capacitor/app` `appUrlOpen` listener in apps/web (not done: out of scope). https App Links to the web host open the page with `?ask=` natively.
- Wake word: NOT implemented (commented placeholder in the manifest snippets).
