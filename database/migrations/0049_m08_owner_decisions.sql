-- 0052 M08 owner decisions.
-- UC-346: the owner confirms the legal review of the consent wording is done. Wording rows are immutable, so existing franchises get a NEW version 2 without the DRAFT marker
-- (consent already given keeps the version it was given under); franchises created from now on are seeded with the final wording as version 1.
-- UC-348: a group invoice is allocated to the members by each member's share percent. Shares are effective-dated and must total 100; the allocation is stored once per source reference.

CREATE OR REPLACE FUNCTION customer.seed_consent(t uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO customer.consent_purpose (tenant_id, code, name, description, required_for_service) VALUES
    (t, 'TRANSACTIONAL', 'Service messages', 'Bills, receipts, dues and order updates', true),
    (t, 'PROMOTIONAL', 'Offers and greetings', 'Offers, new products, festival and birthday greetings', false),
    (t, 'DATA_ADVISORY', 'Advisory and analytics', 'Using purchase and crop data to give advice and plan stock', false)
  ON CONFLICT DO NOTHING;
  INSERT INTO customer.consent_wording (tenant_id, purpose, version, language, wording) VALUES
    (t, 'TRANSACTIONAL', 1, 'en', 'We may send you bills, receipts, due reminders and order updates about your purchases.'),
    (t, 'PROMOTIONAL', 1, 'en', 'We may send you offers, new product information and greetings. You can stop these at any time.'),
    (t, 'DATA_ADVISORY', 1, 'en', 'We may use your purchase and crop details to give you advice and to plan the stock we keep for you.')
  ON CONFLICT DO NOTHING;
$$;

INSERT INTO customer.consent_wording (tenant_id, purpose, version, language, wording)
SELECT w.tenant_id, w.purpose, w.version + 1, w.language, regexp_replace(w.wording, '^DRAFT - ', '')
  FROM customer.consent_wording w
 WHERE w.language = 'en' AND w.wording LIKE 'DRAFT - %'
   AND w.version = (SELECT max(x.version) FROM customer.consent_wording x WHERE x.tenant_id = w.tenant_id AND x.purpose = w.purpose);

CREATE TABLE customer.group_share (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  group_id       uuid NOT NULL,
  customer_id    uuid NOT NULL,
  effective_from date NOT NULL,
  share_pct      numeric(7,4) NOT NULL CHECK (share_pct > 0 AND share_pct <= 100),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, group_id, customer_id, effective_from),
  FOREIGN KEY (tenant_id, group_id) REFERENCES customer.customer_group (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
CREATE TABLE customer.group_allocation (
  tenant_id      uuid NOT NULL REFERENCES platform.tenant(id),
  id             uuid NOT NULL,
  group_id       uuid NOT NULL,
  source_ref     text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 100),
  amount         numeric(19,2) NOT NULL CHECK (amount > 0),
  as_on          date NOT NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, group_id, source_ref),
  FOREIGN KEY (tenant_id, group_id) REFERENCES customer.customer_group (tenant_id, id)
);
CREATE TABLE customer.group_allocation_line (
  tenant_id      uuid NOT NULL,
  allocation_id  uuid NOT NULL,
  customer_id    uuid NOT NULL,
  share_pct      numeric(7,4) NOT NULL,
  amount         numeric(19,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (tenant_id, allocation_id, customer_id),
  FOREIGN KEY (tenant_id, allocation_id) REFERENCES customer.group_allocation (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer.customer (tenant_id, id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON customer.group_share TO agro_app;
GRANT SELECT, INSERT ON customer.group_allocation, customer.group_allocation_line TO agro_app;
SELECT shared.apply_tenant_rls('customer.group_share');
SELECT shared.apply_tenant_rls('customer.group_allocation');
SELECT shared.apply_tenant_rls('customer.group_allocation_line');
