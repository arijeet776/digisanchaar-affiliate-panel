-- Payout destination, payment record and invoice name for withdrawal requests.
-- (supabase_rest mode needs no SQL: these fields are kept in the row's _extra column.)
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS payout_details JSONB;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS payment_details JSONB;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS invoice_name TEXT;
