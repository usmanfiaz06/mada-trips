-- Richer lease payment tracking: a supplier payment can be split across several bank accounts (grouped), and we
-- record who physically paid. Client lease invoices are linked back to their lease so collection can be tracked.
ALTER TABLE "lease_payments" ADD COLUMN IF NOT EXISTS "paid_by" uuid REFERENCES "users"("id");
ALTER TABLE "lease_payments" ADD COLUMN IF NOT EXISTS "group_id" uuid;
CREATE INDEX IF NOT EXISTS "lease_payments_group_idx" ON "lease_payments" ("group_id");

ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "lease_id" uuid REFERENCES "leases"("id");
CREATE INDEX IF NOT EXISTS "bookings_lease_idx" ON "bookings" ("lease_id");
