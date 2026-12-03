-- Ops Agent runs: one row per scheduled (or manual) sweep, holding the digest of findings and how many
-- follow-up tasks it opened.
CREATE TABLE IF NOT EXISTS "ops_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "ref" text NOT NULL UNIQUE,
  "trigger" text NOT NULL DEFAULT 'manual',
  "findings" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "stats" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "tasks_created" integer NOT NULL DEFAULT 0,
  "created_by" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);
CREATE INDEX IF NOT EXISTS "ops_runs_created_idx" ON "ops_runs" ("created_at");
