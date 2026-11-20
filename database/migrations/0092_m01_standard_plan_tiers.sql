-- 0092 M01 owner issues (Platform admin): the plan list had one entry, a demo plan with every module and no limits. Three standard tiers are added, each with the modules it
-- includes, switched off modules stated as off, and its resource limits. A tier is only created when its code does not exist yet, so a franchise that already has a plan
-- is never touched and running this twice changes nothing. Identity and Organisation are the core and are on in every plan (see domain/entitlements.ts).
--   BASIC       one shop counter: catalogue, stock, sales, customers
--   STANDARD    a growing retailer: + purchases, credit, accounts, compliance, reports, messages
--   ENTERPRISE  everything: + payroll (HR), AI and integrations, and no quotas
DO $$
DECLARE
  t record;
  pid uuid;
  vid uuid;
  m text;
  mods text[] := ARRAY['catalogue','inventory','procurement','sales','customer','credit','finance','compliance','hr','reporting','comms','ai','integration'];
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('BASIC', 'Basic (counter, stock, sales)',
        ARRAY['catalogue','inventory','sales','customer'],
        1::bigint, 5::bigint, 3::bigint, 2000::bigint, 1500::bigint, 2147483648::bigint, 0::bigint, 500::bigint),
      ('STANDARD', 'Standard (adds purchases, credit, accounts, compliance, reports)',
        ARRAY['catalogue','inventory','procurement','sales','customer','credit','finance','compliance','reporting','comms'],
        3::bigint, 25::bigint, 10::bigint, 20000::bigint, 15000::bigint, 21474836480::bigint, 0::bigint, 5000::bigint),
      ('ENTERPRISE', 'Enterprise (every module, no quotas)',
        ARRAY['catalogue','inventory','procurement','sales','customer','credit','finance','compliance','hr','reporting','comms','ai','integration'],
        NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint)
    ) AS v(code, name, on_modules, l_branches, l_users, l_devices, l_skus, l_invoices, l_storage, l_ai, l_messages)
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM platform.plan WHERE lower(code) = lower(t.code));
    pid := gen_random_uuid();
    vid := gen_random_uuid();
    INSERT INTO platform.plan (id, code, name) VALUES (pid, t.code, t.name);
    INSERT INTO platform.plan_version (id, plan_id, version_no) VALUES (vid, pid, 1);
    FOREACH m IN ARRAY mods LOOP
      INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, bool_value) VALUES (vid, 'module.' || m, 'BOOLEAN', m = ANY (t.on_modules));
    END LOOP;
    INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, limit_value) VALUES
      (vid, 'limit.branches', 'LIMIT', t.l_branches),
      (vid, 'limit.users', 'LIMIT', t.l_users),
      (vid, 'limit.devices', 'LIMIT', t.l_devices),
      (vid, 'limit.skus', 'LIMIT', t.l_skus),
      (vid, 'limit.invoices_per_month', 'LIMIT', t.l_invoices),
      (vid, 'limit.storage_bytes', 'LIMIT', t.l_storage),
      (vid, 'limit.ai_quota_units', 'LIMIT', t.l_ai),
      (vid, 'limit.messages_per_month', 'LIMIT', t.l_messages);
    UPDATE platform.plan_version SET status = 'PUBLISHED', published_at = now() WHERE id = vid;
  END LOOP;
END $$;
