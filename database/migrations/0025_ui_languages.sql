-- UI languages: a user may choose English or any of the 22 scheduled languages of India as the display language (UC-033).
-- Only the display preference widens. Customer-facing content (SMS / WhatsApp templates, statements, consent wording) stays English, Hindi and Marathi, so the customer.*, credit.* and comms.* language checks are NOT touched.
ALTER TABLE identity.user_preference DROP CONSTRAINT user_preference_language_check;
ALTER TABLE identity.user_preference ADD CONSTRAINT user_preference_language_check
  CHECK (language IN ('en','hi','bn','te','mr','ta','ur','gu','kn','ml','or','pa','as','mai','sat','ks','ne','sd','kok','doi','mni','brx','sa'));
