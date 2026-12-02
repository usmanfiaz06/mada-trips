-- Keep the sender's display name on an email import, so a booking can be attributed to the agent who
-- sent it even when their "From" address isn't one of our user accounts.
ALTER TABLE "sale_imports" ADD COLUMN IF NOT EXISTS "from_name" text;
