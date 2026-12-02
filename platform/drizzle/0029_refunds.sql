-- Refunds as a tracked two-leg record. The customer leg is money returned now; the supplier leg is what the
-- supplier gives back (often later), as a bank reversal or a credit-line reversal, with a state and a reminder.

CREATE TABLE IF NOT EXISTS "refunds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "ref" text NOT NULL UNIQUE,
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "reason" text,
  "customer_amount" bigint NOT NULL DEFAULT 0,
  "customer_method" text NOT NULL DEFAULT 'transfer',
  "customer_account" text,
  "customer_holder" uuid REFERENCES "users"("id"),
  "customer_date" date NOT NULL,
  "client_fee" bigint NOT NULL DEFAULT 0,
  "supplier_status" text NOT NULL DEFAULT 'due',
  "supplier_method" text NOT NULL DEFAULT 'bank',
  "supplier_amount" bigint NOT NULL DEFAULT 0,
  "supplier_fee" bigint NOT NULL DEFAULT 0,
  "supplier_account" text,
  "supplier_portal_id" uuid REFERENCES "portals"("id"),
  "supplier_due_date" date,
  "supplier_received_date" date,
  "reminder_task_id" uuid REFERENCES "tasks"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "refunds_booking_idx" ON "refunds" ("booking_id");
CREATE INDEX IF NOT EXISTS "refunds_supplier_status_idx" ON "refunds" ("supplier_status");
