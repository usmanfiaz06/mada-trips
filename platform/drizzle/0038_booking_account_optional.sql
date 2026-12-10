-- A sale's "account" is the bank a payment was received into. It used to be set to the form's preselected bank
-- (e.g. SNB) even for pay-later sales where nothing was received, which showed a misleading bank chip in the
-- header. Make it optional, and clear it on sales that never received a payment — leaving sales with real
-- payments untouched.
ALTER TABLE "bookings" ALTER COLUMN "account" DROP NOT NULL;

UPDATE "bookings" b SET "account" = NULL
WHERE b."account" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "payments" p WHERE p.booking_id = b.id);
