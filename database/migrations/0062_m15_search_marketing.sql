-- 0062 M15 UC-264 smart multilingual product search, UC-267 marketing message drafts. Additive.
-- Search aliases make the words farmers use (Hindi, Marathi, Hinglish, crop, pest and trade names) find the catalogue product. Two tables: the DEFAULT aliases (seeded here, the same for every
-- franchise, read-only for the app) and the franchise's OWN aliases (added and switched off by the franchise admin). An alias row says "term means canonical": both are matched the same way.

CREATE TABLE ai.search_alias_default (
  id        serial PRIMARY KEY,
  kind      text NOT NULL CHECK (kind IN ('CROP','PEST','PRODUCT_TYPE','NUTRIENT','OTHER')),
  term      text NOT NULL CHECK (length(btrim(term)) BETWEEN 1 AND 60),
  canonical text NOT NULL CHECK (length(btrim(canonical)) BETWEEN 1 AND 60),
  UNIQUE (term, canonical)
);
GRANT SELECT ON ai.search_alias_default TO agro_app;

CREATE TABLE ai.search_alias (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  id         uuid NOT NULL,
  kind       text NOT NULL DEFAULT 'OTHER' CHECK (kind IN ('CROP','PEST','PRODUCT_TYPE','NUTRIENT','OTHER')),
  term       text NOT NULL CHECK (length(btrim(term)) BETWEEN 1 AND 60),
  canonical  text NOT NULL CHECK (length(btrim(canonical)) BETWEEN 1 AND 60),
  active     boolean NOT NULL DEFAULT true,
  version    integer NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX search_alias_pair ON ai.search_alias (tenant_id, lower(btrim(term)), lower(btrim(canonical)));
SELECT shared.apply_tenant_rls('ai.search_alias');
GRANT SELECT, INSERT, UPDATE ON ai.search_alias TO agro_app;

-- Common agri terms: English / Hindi / Marathi / Hinglish. The matching also normalises the script (Devanagari and Latin meet in one sound key), so a Latin spelling of a Hindi word is enough.
INSERT INTO ai.search_alias_default (kind, term, canonical) VALUES
  ('CROP','makka','maize'),('CROP','मक्का','maize'),('CROP','makai','maize'),('CROP','corn','maize'),('CROP','मका','maize'),
  ('CROP','dhan','paddy'),('CROP','धान','paddy'),('CROP','bhat','paddy'),('CROP','भात','paddy'),('CROP','rice','paddy'),('CROP','chawal','paddy'),
  ('CROP','gehu','wheat'),('CROP','गेहूं','wheat'),('CROP','gahu','wheat'),('CROP','गहू','wheat'),
  ('CROP','kapas','cotton'),('CROP','कपास','cotton'),('CROP','kapus','cotton'),('CROP','कापूस','cotton'),
  ('CROP','ganna','sugarcane'),('CROP','गन्ना','sugarcane'),('CROP','oos','sugarcane'),('CROP','ऊस','sugarcane'),
  ('CROP','soyabean','soybean'),('CROP','सोयाबीन','soybean'),
  ('CROP','pyaz','onion'),('CROP','प्याज','onion'),('CROP','kanda','onion'),('CROP','कांदा','onion'),
  ('CROP','tamatar','tomato'),('CROP','टमाटर','tomato'),('CROP','tomato','tomato'),
  ('CROP','mirch','chilli'),('CROP','मिर्च','chilli'),('CROP','mirchi','chilli'),('CROP','chili','chilli'),
  ('CROP','moongfali','groundnut'),('CROP','मूंगफली','groundnut'),('CROP','shengdana','groundnut'),('CROP','शेंगदाणा','groundnut'),('CROP','peanut','groundnut'),
  ('CROP','arhar','tur'),('CROP','अरहर','tur'),('CROP','toor','tur'),('CROP','तूर','tur'),
  ('CROP','chana','gram'),('CROP','चना','gram'),('CROP','harbhara','gram'),('CROP','हरभरा','gram'),
  ('CROP','jowar','sorghum'),('CROP','ज्वारी','sorghum'),('CROP','bajra','millet'),('CROP','बाजरा','millet'),
  ('CROP','aloo','potato'),('CROP','आलू','potato'),('CROP','batata','potato'),
  ('CROP','bhindi','okra'),('CROP','भिंडी','okra'),('CROP','ladyfinger','okra'),
  ('PRODUCT_TYPE','beej','seed'),('PRODUCT_TYPE','बीज','seed'),('PRODUCT_TYPE','seeds','seed'),
  ('PRODUCT_TYPE','khad','fertilizer'),('PRODUCT_TYPE','खाद','fertilizer'),('PRODUCT_TYPE','khat','fertilizer'),('PRODUCT_TYPE','खत','fertilizer'),('PRODUCT_TYPE','fertiliser','fertilizer'),
  ('PRODUCT_TYPE','keetnashak','insecticide'),('PRODUCT_TYPE','कीटनाशक','insecticide'),('PRODUCT_TYPE','kitaknashak','insecticide'),('PRODUCT_TYPE','कीटकनाशक','insecticide'),('PRODUCT_TYPE','pesticide','insecticide'),
  ('PRODUCT_TYPE','kharpatwarnashak','herbicide'),('PRODUCT_TYPE','खरपतवारनाशी','herbicide'),('PRODUCT_TYPE','tannashak','herbicide'),('PRODUCT_TYPE','तणनाशक','herbicide'),('PRODUCT_TYPE','weedicide','herbicide'),
  ('PRODUCT_TYPE','fafundnashak','fungicide'),('PRODUCT_TYPE','फफूंदनाशक','fungicide'),('PRODUCT_TYPE','buransinashak','fungicide'),('PRODUCT_TYPE','बुरशीनाशक','fungicide'),
  ('PRODUCT_TYPE','pump','sprayer'),('PRODUCT_TYPE','पंप','sprayer'),('PRODUCT_TYPE','fawarni','sprayer'),('PRODUCT_TYPE','फवारणी','sprayer'),
  ('NUTRIENT','di ammonium phosphate','dap'),('NUTRIENT','डीएपी','dap'),('NUTRIENT','डाप','dap'),
  ('NUTRIENT','यूरिया','urea'),('NUTRIENT','yuriya','urea'),('NUTRIENT','neem coated urea','urea'),
  ('NUTRIENT','potash','mop'),('NUTRIENT','पोटाश','mop'),('NUTRIENT','muriate of potash','mop'),
  ('NUTRIENT','jinc','zinc'),('NUTRIENT','जिंक','zinc'),('NUTRIENT','sulphur','sulfur'),('NUTRIENT','गंधक','sulfur'),('NUTRIENT','gandhak','sulfur'),
  ('PEST','sundi','bollworm'),('PEST','सुंडी','bollworm'),('PEST','illi','bollworm'),('PEST','इल्ली','bollworm'),('PEST','gulabi sundi','bollworm'),
  ('PEST','mahu','aphid'),('PEST','माहू','aphid'),('PEST','mava','aphid'),('PEST','मावा','aphid'),
  ('PEST','safed makkhi','whitefly'),('PEST','सफेद मक्खी','whitefly'),('PEST','pandhri mashi','whitefly'),('PEST','पांढरी माशी','whitefly'),
  ('PEST','tidda','locust'),('PEST','टिड्डी','locust'),('PEST','deemak','termite'),('PEST','दीमक','termite'),('PEST','umbi','termite'),('PEST','वाळवी','termite'),
  ('PEST','sunsuni','mite'),('PEST','red mite','mite'),('PEST','thrips','thrips'),('PEST','tikka','leaf spot'),('PEST','टिक्का','leaf spot'),
  ('PEST','gerua','rust'),('PEST','गेरुआ','rust'),('PEST','कीड़ा','pest'),('PEST','कीड','pest')
ON CONFLICT DO NOTHING;
