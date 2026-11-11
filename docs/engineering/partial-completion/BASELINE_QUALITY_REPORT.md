# Baseline quality report

Taken before any change, on `d75a547`, 2026-11-11, local machine, PostgreSQL 16 in docker (port 5433).

| Check                               | Command                  | Result             |
| ----------------------------------- | ------------------------ | ------------------ |
| Typecheck (root and API)            | `npm run typecheck`      | Passed             |
| Lint, zero warnings                 | `npm run lint`           | Passed             |
| Formatting                          | `npx prettier --check .` | Passed             |
| House rules STD-001..011            | `npm run ci:standards`   | Passed             |
| Progress document current           | `npm run docs:check`     | Passed             |
| Unit and architecture tests         | `npm run test:unit`      | Passed, 195 of 195 |
| Full suite (unit, integration, API) | `npm test`               | Passed, 742 of 742 |

No failures, so nothing is classified pre-existing. Not run in the baseline: a production build (the web app has no build step; the API runs from source), security scanning (`security-scheduled.yml` is a remote workflow) and remote CI.
