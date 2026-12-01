-- Consolidated statement of account for a corporate client: the tickets issued to them over a period, on one
-- branded A4 document. Each included booking is tagged with the statement's id (bookings.invoice_id) so it is
-- not billed twice. bookings.invoice_id already exists (reserved); this adds the statements it points at.

CREATE TABLE IF NOT EXISTS "client_statements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "ref" text NOT NULL UNIQUE,
  "client_id" uuid NOT NULL REFERENCES "clients"("id"),
  "title" text NOT NULL DEFAULT 'Statement of Account',
  "period_start" date,
  "period_end" date,
  "show_cost" boolean NOT NULL DEFAULT false,
  "note" text,
  "subtotal" bigint NOT NULL DEFAULT 0,
  "cost_total" bigint NOT NULL DEFAULT 0,
  "ticket_count" integer NOT NULL DEFAULT 0,
  "status" text NOT NULL DEFAULT 'issued',
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "client_statements_client_idx" ON "client_statements" ("client_id", "created_at");
