# ADR 0011 - M08 Customer, Farmer & Crop Planning

Status: **PROPOSED - implementation decisions awaiting owner approval.** Design record, not an approval. Source: the M08 use-case documents (UC-141..160, UC-336..350, UC-G01) and the code read before this work.

## Where it lives

`modules/customer` (migrations `0019`..`0021`), with the slices of other modules it needs: M09 credit (`modules/credit`), M07 sales (`modules/sales`), M04 catalogue lookups, and a first slice of M14 (`modules/comms`). API controllers: `agri`, `crm`, `crm-admin`, `portal`. Web: `pages/customers.js`, `pages/crm-admin.js`. Permission domains `crm`, `agri`, `privacy`, `territory` map to the `customer` module in the module DAG.

## Decisions

1. **Immutable records are never rewritten by a merge.** Consent, interactions, complaint events, KYC access log, loyalty ledger, verified application records, receivables, receipts and invoices are protected by triggers. A merge keeps the old customer as `MERGED`, stores an alias (`customerAliases`) so every read treats both ids as one customer, re-links only editable tables (recorded in `merge_log.moved`), and moves the money with one reclass journal (`MERGE_RECLASS`; undo is `MERGE_UNDO`). Undo is allowed for 7 days and only if the old record has had no new financial activity.
2. **Anonymisation keeps what tax law needs.** Name, mobile, address, birth date, KYC files, contacts, visit notes and plot locations are erased; the customer row, GSTIN, invoices and totals stay. Blocked while dues exist. Owner permission, typed confirmation and a reason are required. The interaction table accepts an update only while the session flag `customer.anonymizing` is on.
3. **Consent is a registry, not a fixed list.** Purposes carry wording versions; a consent stores the version. Transactional and service messages are allowed unless withdrawn; promotional needs a grant. Consent is checked when a message is queued and again when it is dispatched. STOP and the opt-out link withdraw promotional consent.
4. **No message is marked sent without a provider.** `MessageSender` is a port; with none wired, messages stay `QUEUED`. The portal sign-in code is sent straight to the port, never written to the message table (only a "[not stored]" delivery row).
5. **Portal sessions are scoped by token.** `<tenant id>.<random>`; only an HMAC is stored; the customer is the token's, never a request parameter; an unknown number gets the same answer as a known one; a shared mobile never signs in.
6. **Money and area are decimal-safe.** Area is stored in acres (1 ha = 2.4711 ac, 1 guntha = 0.025 ac); money uses scaled integers. Crop stage is derived from the sowing date and the crop master's stage days, not stored.
7. **Crop master starter list is general knowledge.** Seeded per franchise and marked UNREVIEWED until the owner reviews it for the region (`agri.reference.manage`).
8. **Segments use a closed rule list.** Rule fields are fixed in code (no religion, caste, health, etc.); values are parameters; a cohort below the minimum size is shown as a flag, not a list; members are returned only with a consent purpose and channel.
9. **KYC files are encrypted in the application** (AES-256-GCM, `KYC_ENCRYPTION_KEY`; the endpoint answers 503 when the key is missing) and stored in the database until the object-store decision is made.
10. **`Subject.directoryUserId`** was added: the token subject is the identity-provider id, but officers, assignees and tasks refer to directory users.
11. **Territory scope is a restriction permission.** `customer.scope.territory` (granted to Field Officer) limits a user to their assigned territories plus customers they registered. Enforced in one place (`apps/api/src/territory-scope.ts`, a global interceptor): requests naming a customer are 403 outside the scope, list answers are filtered, the customer search filters in SQL. Roles without the permission are unchanged. Customer lists, complaints, tasks, bookings, group lists (groups with a member in scope) and the demand estimate are filtered in SQL; duplicates are filtered after the query.

## Open decisions (owner)

- **D3001-OD-01..04** - retention periods, who may anonymise, the minimum cohort size, and the portal session length are set to conservative defaults in code and need confirming.
- **UC-344-OD-01** - default complaint SLA hours by severity are an assumption.
- **UC-346-OD-01** - consent wording is a DRAFT and needs legal review in each language.
- **UC-348-OD-01** - how a group invoice is allocated to members.
- **M02-OD-14** - object storage for KYC files and photos.

## Not built (and why)

- **SMS / WhatsApp provider adapter** (M14): no vendor chosen. Messages queue.
- **Scheduler**: runs in the API process when `CRM_SCHEDULE_MINUTES` is set (every active franchise, no overlap); a separate worker process is not built.
- **Loyalty discount at the counter** (UC-134/135, M07). Points accrual exists (1 per 100 rupees, an assumption).
- **Knowledge base advice** and AI insights in the 360 view; open orders in the 360 view.
- **XLSX import.**
