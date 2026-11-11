# CI validation report

Local run on the working tree after batch 1. Remote CI was not run (this branch is not pushed).

| Check                               | Command                  | Baseline     | Final                                        |
| ----------------------------------- | ------------------------ | ------------ | -------------------------------------------- |
| Typecheck                           | `npm run typecheck`      | Passed       | Passed                                       |
| Lint, zero warnings                 | `npm run lint`           | Passed       | Passed                                       |
| Formatting                          | `npx prettier --check .` | Passed       | Passed                                       |
| House rules                         | `npm run ci:standards`   | Passed       | Passed                                       |
| Progress document                   | `npm run docs:check`     | Passed       | Passed (regenerated after the tracker edits) |
| Unit and architecture               | `npm run test:unit`      | 195 of 195   | 195 of 195                                   |
| Integration and API tests           | `npm test`               | 742 of 742   | 750 of 750                                   |
| Migrations smoke                    | part of `npm test`       | Passed       | Passed (no migration was added)              |
| Security scanning, deploy workflows | remote only              | Not Executed | Not Executed                                 |
