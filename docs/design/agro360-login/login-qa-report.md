# Login experience: design and QA report

Written 2026-11-25. Scope: the AGRO 360 AI sign-in screen.

## 1. How sign-in works here (discovery)

- The web app has **no password form of its own**. The landing page's "Sign in" button starts an OpenID Connect (PKCE) redirect to Keycloak (`apps/web/src/auth.js`, `login()`), Keycloak shows the login page, and the app finishes the code exchange on return. The login page is the Keycloak theme `agro360` (`infra/keycloak/themes/agro360/login`, parent `keycloak.v2`), mounted into the Keycloak container and selected by `scripts/env/keycloak-bootstrap.ts`.
- So the login experience was built **as that theme**. Endpoints, request contracts, sessions, tokens, validation, lockout, password recovery and redirects are Keycloak's and were not touched. Remember-me, registration and social login are not enabled in the realm, so they are not shown; no privacy or terms link exists in the product, so none was invented.
- Dev stack used for testing: Docker (PostgreSQL, Redis, Keycloak 26.0.8, ...), `npm run env:setup`, the API (`npm run api:dev`) and the web server (`npm run web:dev`).

## 2. What was built

| Part                                                                                                         | Files                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Split screen: story panel left (picture, film on wide screens, words, three input categories), sign-in right | `template.ftl` (the v2 template plus the panel), `resources/css/agro.css` (rewritten in the flat design)                                                            |
| Words in English, Hindi, Marathi                                                                             | `messages/messages_en.properties`, `_hi`, `_mr` (Hindi and Marathi are **drafts for a native-speaker review**; keys not translated fall back to Keycloak's English) |
| Film and pointer depth, both optional                                                                        | `resources/js/agro-login.js`                                                                                                                                        |
| Assets                                                                                                       | `resources/img/*`, `resources/video/story.mp4` (stand-ins, see `higgsfield-asset-manifest.md`)                                                                      |
| Realm languages `en`, `hi`, `mr` (needed for the language list)                                              | `scripts/env/keycloak-bootstrap.ts` (re-applied on every run)                                                                                                       |
| The app's chosen language opens the sign-in in that language                                                 | `apps/web/src/auth.js` (adds the standard `ui_locales` when the app language is en, hi or mr)                                                                       |
| Lint knows the theme script is browser code                                                                  | `eslint.config.js` (one glob)                                                                                                                                       |

Behaviour: dark and light follow the visitor's colour setting through Keycloak's own `pf-v5-theme-dark` class (no second theme system); flat design (solid fills, 1 px outlines, no blur, shadow or gradient); one focus ring; hover and press on buttons and the password toggle; field focus outline; a ring turns inside the Sign In button while it submits (the form already disables it); a failed sign-in shows the red inline message with an icon and a small nudge; the story words rise in once; the picture and words drift a few pixels against each other with the pointer (pointer devices only). Phones and tablets up to 900 px get a compact story banner above the form with the brand, the headline and the picture only (no film, no extra downloads of the tiles), and the form is immediately visible.

## 3. Evidence (headless Chrome driving the real Keycloak page, real events)

| Check                                                              | Result                                                                                                                                                                                 |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Widths 320, 375, 390, 430, 768, 1024, 1440 (light) and 1440 (dark) | Page renders, **no horizontal overflow** at any of them; form fully visible without scrolling at 1440 x 900                                                                            |
| Film (1440)                                                        | Starts and plays (1280 px, muted, looping); transfer 6.6 MB                                                                                                                            |
| Reduced motion                                                     | Film removed (`removed`), no entrance animation (`none`), page works                                                                                                                   |
| Password visibility                                                | `password` to `text` to `password`; the button's accessible name follows ("Show password")                                                                                             |
| Keyboard                                                           | Tab order: language list, username, password, show-password, forgot-password link, Sign In; focus ring visible on each                                                                 |
| Wrong password                                                     | Red inline "Invalid username or password." with icon and red field outline; the Sign In button was disabled while submitting (loading state)                                           |
| Language                                                           | Hindi and Marathi switch from the page's list: headline, title, label, button and page `lang` all change; no overflow; Devanagari renders in a system font (line-height raised for it) |
| App language carried over                                          | App set to Marathi, "Sign in" opens `.../auth?...&ui_locales=mr` and the page is in Marathi                                                                                            |
| Real sign-in                                                       | Seeded dev account `a.owner` (local Keycloak only) signs in and lands back in the app with the shell rendered; the account is greeted in the chosen language                           |
| Console                                                            | no errors on the login page or the app                                                                                                                                                 |
| LCP / CLS (1440, no throttling, local)                             | LCP 1.87 s (the poster image), FCP 1.84 s, **CLS 0.0000**                                                                                                                              |
| Transfer on the login page                                         | CSS 1,750 KB (Keycloak's PatternFly, not ours), images 286 KB, film 6.6 MB (wide screens only), JS 5 KB                                                                                |

Also verified on real signed-in screens: the shared page-header parallax from the earlier work (`parallax.js`) applies on `#/reports` (header shifts 40 px and fades to 0.1 at 250 px of scroll). It does not apply on the Home screen, which has its own header.

## 4. Repository checks

| Command                                     | Result                                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                         | pass                                                                                                  |
| `npm run lint`                              | pass (after the one-line browser-globals glob for the theme script)                                   |
| `npm run test:unit` (unit and architecture) | 621 of 621 pass                                                                                       |
| `prettier --check` on every changed file    | pass                                                                                                  |
| Integration and end-to-end suites           | **not run** (they need the disposable test database)                                                  |
| "Production build"                          | **not applicable**: the repository has no build step; the theme is static files mounted into Keycloak |

## 5. Gates

| Gate                                | Status                       | Evidence                                                                                      |
| ----------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------- |
| G1 repository discovery             | PASSED                       | section 1                                                                                     |
| G2 authentication architecture      | PASSED                       | section 1 (Keycloak OIDC, theme-only change)                                                  |
| G3 art direction                    | IN PROGRESS                  | built to the brief; not formally approved by the owner                                        |
| G4 Higgsfield generation documented | PASSED as documentation only | `higgsfield-asset-manifest.md`; **nothing was generated**                                     |
| G5 visual assets verified           | NOT PASSED                   | stand-ins; licence of the film unverified                                                     |
| G6 desktop                          | PASSED                       | section 3                                                                                     |
| G7 mobile                           | PASSED                       | section 3                                                                                     |
| G8 authentication preserved         | PASSED                       | real sign-in, wrong password, redirect                                                        |
| G9 multilingual                     | IN PROGRESS                  | works in en, hi, mr; Hindi and Marathi wording needs review                                   |
| G10 accessibility                   | IN PROGRESS                  | keyboard, focus, labels, reduced motion checked; no screen-reader run, contrast judged by eye |
| G11 performance                     | IN PROGRESS                  | LCP, CLS, transfer measured; **Lighthouse not run**; INP not measured                         |
| G12 regression                      | IN PROGRESS                  | typecheck, lint, 621 unit tests pass; integration suites not run                              |
| G13 production build                | NOT APPLICABLE               | no build step                                                                                 |
| G14 asset documentation             | PASSED                       | manifest                                                                                      |
| G15 screenshots and visual review   | PASSED for Chrome            | desktop dark and light, tablet, four phone widths, Hindi, error state                         |

## 6. Known limitations

- Chrome only; Firefox, Edge and Safari not run. `:has()`, CSS `translate`, `<picture>` and `dvh` are used (all current browsers).
- The page-weight leader is Keycloak's own PatternFly CSS (1.75 MB); replacing the parent theme would fix that but is a larger change.
- The film and the three tiles are stand-ins; see the manifest.
- The production Keycloak also needs the theme mounted and the realm locales applied: running `scripts/env/keycloak-bootstrap.ts` does the second part; `infra/aws/compose.yml` already mounts the theme directory.
- Page transitions between sign-in steps (for example forgot password) use Keycloak's normal page loads.
