-- 0099 Simpler usernames: a username may now also contain @ and + (for example Rushikesh@_.06), still 3 to 40 characters with no spaces. These are the characters the sign-in service accepts in a login name,
-- so every username that passes this check can be created there. Existing usernames stay valid (the new rule is wider than the old one). Capitals still do not make a different name (unique index on lower(username)).
-- Forward only. Rollback = put the old check back once no username holds @ or +.
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'identity.user_account'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%username%~%'
  LOOP
    EXECUTE format('ALTER TABLE identity.user_account DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

ALTER TABLE identity.user_account
  ADD CONSTRAINT user_account_username_check CHECK (username ~ '^[A-Za-z0-9._@+-]{3,40}$');
