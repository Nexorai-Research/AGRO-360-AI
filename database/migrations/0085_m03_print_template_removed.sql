-- M03 UC-043: a print template can be deleted from the Print list. The row is kept (marked removed) rather than dropped: a document type must still print, so
-- invoices and other documents keep using the built-in default layout for a removed type, and the type can be added back later.
ALTER TABLE org.print_template ADD COLUMN removed_at timestamptz;
