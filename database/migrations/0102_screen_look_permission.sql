-- 0102 Screen look (My account > Preferences): one new feature code decides whether a franchise's people may choose between the two looks of the screens. It changes appearance only; it reads and writes no business data.
-- It is a switch for the whole franchise, set by the platform administrator (New franchise form or Access control screen) and OFF until then. It is deliberately given to NO role: a franchise admin must be
-- able to assign every role without holding it. The application gives it to everyone in a franchise whose feature list has it (OPT_IN_PERMISSIONS).
-- Additive only. Rollback = delete the franchise_feature rows for this code, then the permission row.
INSERT INTO identity.permission (code, module, description) VALUES
  ('org.screen_look.choose', 'org', 'Choose how your own screens look (Green or Blue), on My account');
