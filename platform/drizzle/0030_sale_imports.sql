-- Sale imports: a booking captured from a forwarded/BCC'd supplier email or an uploaded confirmation, parsed
-- into a ready-filled DRAFT. Nothing hits the books until an agent confirms it into a real sale.

CREATE TABLE IF NOT EXISTS "sale_imports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "ref" text NOT NULL UNIQUE,
  "source" text NOT NULL DEFAULT 'upload',
  "status" text NOT NULL DEFAULT 'pending',
  "from_email" text,
  "subject" text,
  "raw_text" text,
  "service_type" text NOT NULL DEFAULT 'flight',
  "supplier" text,
  "pnr" text,
  "ticket_numbers" text,
  "passengers" text,
  "travellers" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "description" text,
  "travel_date" date,
  "details" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "net_cost" bigint,
  "sell_price" bigint,
  "client_hint" text,
  "matched_client_id" uuid REFERENCES "clients"("id"),
  "booking_id" uuid REFERENCES "bookings"("id"),
  "created_by" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "sale_imports_status_idx" ON "sale_imports" ("status", "created_at");
