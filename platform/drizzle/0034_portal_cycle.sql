-- B2B portals can settle two ways: a prepaid/credit line that each sale draws from (default), or a weekly
-- post-paid cycle (iTrip) where sales accumulate on account and are paid every cycle day (Monday).
ALTER TABLE "portals" ADD COLUMN IF NOT EXISTS "settlement" text NOT NULL DEFAULT 'credit';
ALTER TABLE "portals" ADD COLUMN IF NOT EXISTS "cycle_day" integer NOT NULL DEFAULT 1;
-- An unpaid supplier cost sitting on a portal's weekly cycle points at that portal.
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "cycle_portal_id" uuid REFERENCES "portals"("id");
