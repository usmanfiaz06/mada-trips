-- Learned client matching: remember an import's free-text client hint ("KEO", "al noor") → the client a human
-- confirmed it to, so the same hint auto-matches next time and the import can auto-confirm without review.
-- One row per normalised hint; the latest confirmed client wins (upsert on the unique hint).
CREATE TABLE IF NOT EXISTS "client_aliases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "hint" text NOT NULL,
  "client_id" uuid NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "times_seen" integer NOT NULL DEFAULT 1,
  "created_by" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "client_aliases_hint_idx" ON "client_aliases" ("hint");
