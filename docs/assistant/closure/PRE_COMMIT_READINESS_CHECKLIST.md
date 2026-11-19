# Pre-Commit Readiness Checklist

No commit, push, merge, deployment or release was made. This list is for the person who will decide. State is as known at the end of Prompt 10: items marked Reported come from Prompt 09, not from a re-run.

| #   | Item                        | State    | Evidence or action                                                                                                                                                                                     |
| --- | --------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Frozen baseline consistency | Reported | No frozen document was rewritten; Prompt 09 changed no `arch/`, `contracts/` or `governance/` file. Re-check before commit with `git diff` on those paths.                                             |
| 2   | Owner decision status       | OPEN     | Eight decisions and the WP-F4 lifecycle pending. None blocks the committed foundation code itself.                                                                                                     |
| 3   | Protected file review       | Reported | Not changed: `package.json`, lockfile, migrations, workflows, `app.ts`, configuration. Re-check `git status` before commit.                                                                            |
| 4   | Source change review        | TO DO    | Modified: `assistant-core.ts`, `assistant.controller.ts`, `modules/ai/src/public/index.ts`. Added: 4 API files, 1 module file, 1 browser file, test files. A human review of the diff is not yet done. |
| 5   | Test evidence               | Reported | 604 of 604 unit, 1559 of 1559 full suite. Re-run on the final tree before commit (the cluster was removed).                                                                                            |
| 6   | Security verification       | Reported | `foundation/FOUNDATION_SECURITY_VERIFICATION.md`. Independent review not done.                                                                                                                         |
| 7   | Browser verification        | NOT DONE | Required: open the panel in a real browser, ask, confirm a card, close and reopen; check the new tool review does not remove tools a normal user needs.                                                |
| 8   | Provider verification       | NOT DONE | Required: one run against the configured provider mode; blocked in production use by VF-03 for any release sending data out.                                                                           |
| 9   | CI execution                | NOT DONE | Required: open a pull request so `Gate: unit tests` runs; integration and end-to-end gate runs after merge (cannot be required, per `docs/ci.md`).                                                     |
| 10  | Required approvals          | OPEN     | Owner approval to commit (open condition C9); acceptance of the two behaviour changes; MD-08 confirmation (no workflow change).                                                                        |
| 11  | Untracked documents         | TO DO    | `docs/assistant/` is untracked, including this folder; decide whether it is committed with the code or separately.                                                                                     |
| 12  | Branch                      | Info     | Work is on branch `97-ai-assistance-harness`; a commit needs the owner's explicit request.                                                                                                             |

Do not commit until items 4, 5 and 10 are done; items 7 to 9 are best done before merging.
