-- 0091 M01 owner issues (Platform admin): where a franchise operates. The Franchises table shows a Location (city or district) next to the state, and the create / edit forms take it.
ALTER TABLE platform.tenant
  ADD COLUMN city text CHECK (city IS NULL OR length(btrim(city)) BETWEEN 2 AND 80);
