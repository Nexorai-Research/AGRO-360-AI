-- 0040 M06 UC-104: the TDS withheld when a supplier bill is paid. The payment voucher stays at the gross amount that settles the payable; the cash that leaves is the gross less the TDS withheld,
-- and the TDS goes to the TDS payable ledger. It is kept per allocation, so a bill's withheld total can never exceed what M11 computed for it (the sum is checked in the application, under the bill lock).
ALTER TABLE procurement.payment_allocation ADD COLUMN tds_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (tds_amount >= 0 AND tds_amount < amount);
