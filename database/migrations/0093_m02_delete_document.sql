-- M02 document library: a document can now be deleted for good (the file and every version), by a person who may manage documents.
-- Until now both tables refused every DELETE. The refusal stays for everything else: a delete is allowed only inside the one statement block that names that document
-- (the application sets agro.purge_document to its id for the transaction), so a stray DELETE, or a delete of any other document, is still refused. Updating a stored version stays refused.
-- Additive only. Rollback = restore the two old triggers and revoke DELETE.

CREATE FUNCTION org.guard_document_purge() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND coalesce(current_setting('agro.purge_document', true), '') = (to_jsonb(OLD) ->> TG_ARGV[0]) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_RECORD: % on %.% is not allowed', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;

DROP TRIGGER document_version_immutable ON org.document_version;
CREATE TRIGGER document_version_no_update BEFORE UPDATE ON org.document_version FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();
CREATE TRIGGER document_version_delete_guard BEFORE DELETE ON org.document_version FOR EACH ROW EXECUTE FUNCTION org.guard_document_purge('document_id');

DROP TRIGGER document_no_delete ON org.document;
CREATE TRIGGER document_delete_guard BEFORE DELETE ON org.document FOR EACH ROW EXECUTE FUNCTION org.guard_document_purge('id');

GRANT DELETE ON org.document, org.document_version TO agro_app;
