-- 0050 M14 delivery status: a provider (the mock one today, a real gateway later) reports whether a SENT message was delivered.
ALTER TABLE comms.message ADD COLUMN delivery_status text CHECK (delivery_status IS NULL OR delivery_status IN ('PENDING','DELIVERED','UNDELIVERED'));
ALTER TABLE comms.message ADD COLUMN delivered_at timestamptz;
-- supplier-facing sends (purchase orders, bank-change notices) go through the same provider; the send log keeps the provider reference
ALTER TABLE procurement.po_send_log ADD COLUMN provider_ref text;
ALTER TABLE procurement.po_send_log ADD COLUMN delivery_status text CHECK (delivery_status IS NULL OR delivery_status IN ('PENDING','DELIVERED','UNDELIVERED'));
