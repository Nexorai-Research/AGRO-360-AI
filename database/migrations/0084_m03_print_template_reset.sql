-- M03 UC-043: deleting a customised print template. A document type with no row prints with the built-in defaults, so removing the row is the same as
-- "back to default". The app role could only insert and update the table until now.
GRANT DELETE ON org.print_template TO agro_app;
