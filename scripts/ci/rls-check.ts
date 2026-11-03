// The multi-tenancy invariant as a catalog query: every table that has a tenant_id column must have row-level security ENABLED and FORCED
// (forced, so even the table owner is subject to the policies). Shared by the migrations smoke test and its integration test.
export const UNPROTECTED_TENANT_TABLES = `
  SELECT n.nspname || '.' || c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
   ORDER BY 1`;
