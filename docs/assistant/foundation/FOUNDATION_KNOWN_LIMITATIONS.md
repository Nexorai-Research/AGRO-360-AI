# Foundation Known Limitations

1. No cap on tool calls per turn, and no conversation size limit beyond the existing 40 messages and 120,000 characters (MD-03).
2. No `contractVersion` field (VF-06, needs an approved change).
3. No server-side conversation, session or persistence (WP-T4 blocked); the browser session model (F4) exists but is not wired.
4. Payments and customer creation rely on the on-screen confirmation plus the API permission check. No server-side approval or execute step (VF-01, VF-02, VF-04).
5. No new provider adapter; only the two configured modes. Provider terms are open (VF-03).
6. The chat permission is not tightened and the identity seed is unchanged (VF-10); some roles lack `ai.assistant.use`, so AI advice reads fail for them.
7. No per-tool-call audit rows and no schema additions (one row per turn only).
8. The per-person rate limit is per API process, not shared across instances.
9. The documentation-based dependency test was not built because the docs are untracked.
10. Behaviour change: the CLI provider's stream failures are now recorded as ERROR rows.
11. CI: no workflow change; the new integration tests run in the existing post-merge gate (MD-08 open). They were run only locally on the disposable cluster.
12. Not verified: real browser behaviour, a real provider, voice, WP-T1c and later packages.
