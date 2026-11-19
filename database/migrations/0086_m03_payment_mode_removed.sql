-- M03 UC-044: a payment mode can be deleted from the Payment modes list. The row is kept (marked removed, switched off, ledger link cleared): payments already posted
-- refer to the mode code, and a mode can be added back later. A removed mode is simply a disabled one for sales and finance.
ALTER TABLE org.payment_mode ADD COLUMN removed_at timestamptz;
