-- M08 UC-345: points earned from purchases. accrued_points remembers how many of the account's points came from purchases, so the accrual job is idempotent.
ALTER TABLE customer.loyalty_account ADD COLUMN accrued_points bigint NOT NULL DEFAULT 0;
