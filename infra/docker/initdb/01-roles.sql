-- Dev-only role bootstrap. Passwords here are for local containers only.
-- The application role must never be a superuser and must never have BYPASSRLS (ADR-A1).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agro_app') THEN
    CREATE ROLE agro_app LOGIN PASSWORD 'agro_app_dev' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  ELSE
    ALTER ROLE agro_app LOGIN PASSWORD 'agro_app_dev' NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
