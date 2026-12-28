-- Payment kind so a security deposit or penalty no longer counts as rent against the lease term.
-- Existing rows are rent (that is all paySupplier recorded before).
ALTER TABLE lease_payments ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'rent';
