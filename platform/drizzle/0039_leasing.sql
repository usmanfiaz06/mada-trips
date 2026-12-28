-- Vehicle leasing (fleet lease-in): vehicles Mada leases in from partners and assigns to clients. Supplier
-- payments post bank_transactions (so the bank stays right); client charges are raised as transport bookings.
CREATE TABLE IF NOT EXISTS "lease_suppliers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "contact" text,
  "phone" text,
  "notes" text,
  "active" boolean NOT NULL DEFAULT true,
  "created_by" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "leases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "ref" text NOT NULL UNIQUE,
  "status" text NOT NULL DEFAULT 'active',
  "supplier_id" uuid REFERENCES "lease_suppliers"("id"),
  "client_id" uuid REFERENCES "clients"("id"),
  "portal_request_id" uuid REFERENCES "portal_requests"("id"),
  "vehicle_id" uuid REFERENCES "vehicles"("id"),
  "make" text, "model" text, "year" integer, "color" text,
  "plate" text,
  "istimara" text,
  "istimara_expiry" date,
  "vin" text,
  "driver_name" text, "driver_phone" text, "driver_id_no" text,
  "supplier_monthly" bigint NOT NULL DEFAULT 0,
  "term_months" integer NOT NULL DEFAULT 12,
  "start_date" date,
  "end_date" date,
  "supplier_bill_day" integer NOT NULL DEFAULT 1,
  "supplier_paid_through_month" integer NOT NULL DEFAULT 0,
  "client_monthly" bigint NOT NULL DEFAULT 0,
  "client_term_months" integer NOT NULL DEFAULT 12,
  "client_bill_offset_days" integer NOT NULL DEFAULT 30,
  "client_billed_through_month" integer NOT NULL DEFAULT 0,
  "note" text,
  "created_by" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "leases_status_idx" ON "leases" ("status");
CREATE INDEX IF NOT EXISTS "leases_client_idx" ON "leases" ("client_id");
CREATE INDEX IF NOT EXISTS "leases_supplier_idx" ON "leases" ("supplier_id");

CREATE TABLE IF NOT EXISTS "lease_payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "lease_id" uuid NOT NULL REFERENCES "leases"("id") ON DELETE CASCADE,
  "months" integer NOT NULL DEFAULT 1,
  "amount" bigint NOT NULL,
  "due_date" date,
  "paid_date" date,
  "account" text,
  "reference" text,
  "bank_txn_id" uuid,
  "status" text NOT NULL DEFAULT 'paid',
  "recorded_by" uuid REFERENCES "users"("id"),
  "note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "lease_payments_lease_idx" ON "lease_payments" ("lease_id");

CREATE TABLE IF NOT EXISTS "lease_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "lease_id" uuid NOT NULL REFERENCES "leases"("id") ON DELETE CASCADE,
  "type" text NOT NULL,
  "event_date" date NOT NULL,
  "description" text NOT NULL,
  "ticket_no" text,
  "included" boolean NOT NULL DEFAULT false,
  "supplier_cost" bigint NOT NULL DEFAULT 0,
  "supplier_paid" boolean NOT NULL DEFAULT false,
  "supplier_account" text,
  "supplier_bank_txn_id" uuid,
  "client_charge" bigint NOT NULL DEFAULT 0,
  "client_booking_id" uuid REFERENCES "bookings"("id"),
  "status" text NOT NULL DEFAULT 'open',
  "recorded_by" uuid REFERENCES "users"("id"),
  "note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "lease_events_lease_idx" ON "lease_events" ("lease_id");

-- Grant the new permission to existing director roles so Leases is available right after deploy. Idempotent.
UPDATE "roles" SET "permissions" = array_append("permissions", 'leases.manage')
WHERE 'settings.manage' = ANY("permissions") AND NOT ('leases.manage' = ANY("permissions"));
