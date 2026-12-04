-- When we plan to pay the supplier for an unpaid cost (e.g. "in 7 days"). Drives the ops agent's follow-up.
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "supplier_pay_due" date;
