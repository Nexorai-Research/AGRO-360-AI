# ADR 0010 - Platform configuration (field and menu), document library and bulk-import history

Status: **PROPOSED - implementation decisions awaiting owner approval.** Design record, not an approval. Source: the "MobixFL web project prompt" the owner asked us to compare against (sections 10, 15, 16). It describes a different product, so only the ideas that fit AGRO 360 AI were taken; the rest is listed under "Not built".

## Where it lives

All of it is inside **M03 Organisation & Configuration** (`modules/org`, migration `0018_platform_configuration.sql`), with the import-history read in **M04** (`modules/catalogue`). No new module id was added: the approved dependency DAG (`docs/architecture/module-dag.json`) is unchanged, and `org.*` permission codes already belong to M03. If the owner wants these as separate modules, the code moves without changing the API.

## Decisions

1. **Field configuration is a registry plus overrides.** `FIELD_REGISTRY` (code) lists the screens and fields that can be configured and which of them are _locked_ (always shown, always required). A franchise stores only overrides in `org.field_config` (shown, required, label per language en/hi/mr, order). A field outside the registry is refused, a locked field cannot be hidden or made optional, a hidden field cannot be required. Overrides are applied by the web form (`formDialog({ screen })`); **the API still validates the values itself**, so hiding a field never lets bad data in. Screens wired today: `users.create`, `users.edit`, `documents.upload`. (M03-OD-14: which further screens, and whether the API should reject a value for a franchise-hidden field.)
2. **Menu configuration changes name and order only.** `org.menu_config` has no "hidden" column and the API refuses a `visible`/`hidden` key: access (permissions) decides what a person sees, so this cannot act as a module switch. The Home entry always stays first.
3. **Who may do what.** Reading both configurations needs only `identity.session.view` (every signed-in user: forms and menus must render). Writing needs the existing `org.settings.manage`. No new permission code was added for configuration.
4. **Document library.** Tables `org.document` + `org.document_version`. Files are stored **in the database (bytea)**, 4 MB limit, until the object-storage decision is made (M02-OD-14). Every version is kept (immutable), the same content (SHA-256) can exist once per franchise, nothing is deleted (deactivate / restore). The file type comes from the file's own bytes and must agree with its extension (PDF, DOC/DOCX, XLS/XLSX, CSV, JPG, PNG); a renamed executable is refused. Status is derived: Active, Expiring soon (30 days), Expired, Inactive. New permissions `org.document.view` (Franchise Admin, Branch Manager, Accountant, Auditor) and `org.document.manage` (Franchise Admin). Upload and download travel as base64 inside JSON (the API body limit is 6 MB). Download is audited. (M03-OD-15: object storage, larger limit, virus scanning, retention.)
5. **Bulk-import history.** Product imports already keep a job (`catalogue.import_job`) with per-row outcomes. `GET /products/import-jobs` lists them (newest first, cursor paging, `product.import`), and the web "Import history" screen links each to its error report. Import itself stays the validate -> preview -> commit flow from ADR 0006.

## Not built (and why)

- **Background import/export workers with a live progress bar.** Imports run inside one request (up to 10,000 rows), so there is nothing to poll. A queue needs the worker/BullMQ design and object storage (M16 / M02-OD-14).
- **XLSX import/export.** CSV only until the spreadsheet-library dependency is approved (M04-OD-09).
- **Imports of other masters (customers, suppliers, users).** Only products have an importer; the history screen is written for products and a `entity` field is already in the response so others can be added.
- **Document preview inside the page and an Activity tab.** Download works; the version list is the activity record, and the franchise Audit trail shows upload / replace / download / deactivate / restore events.
- **Per-user table preferences synced to the server, custom (user-defined) fields, form step layout.** Not part of this slice.
