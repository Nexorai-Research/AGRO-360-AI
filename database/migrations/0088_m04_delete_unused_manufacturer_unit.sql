-- 0088 M04 owner issues (Operations / Products): a manufacturer or a unit of measure that nothing refers to can be deleted from the screen.
-- The application checks "in use" first (brands, products, alternate units); the foreign keys remain the final guard. Nothing else gains DELETE.
GRANT DELETE ON catalogue.manufacturer, catalogue.uom TO agro_app;
