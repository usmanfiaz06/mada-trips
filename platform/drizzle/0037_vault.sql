-- Credential vault: a directory of the company's platform logins. Passwords and private notes are stored
-- encrypted (AES-256-GCM, key in the VAULT_KEY env secret) and only decrypted on an audited reveal. Directors
-- manage and see everything; vault_access lists who else may see an entry and whether they may reveal its secret.
CREATE TABLE IF NOT EXISTS "vault_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "platform" text,
  "parent_id" uuid REFERENCES "vault_items"("id") ON DELETE SET NULL,
  "url" text,
  "username" text,
  "secret_cipher" text,
  "note_cipher" text,
  "hint" text,
  "auth_method" text NOT NULL DEFAULT 'none',
  "otp_contact" text,
  "otp_holder_id" uuid REFERENCES "users"("id"),
  "authenticator_holder_id" uuid REFERENCES "users"("id"),
  "archived" boolean NOT NULL DEFAULT false,
  "sort" integer NOT NULL DEFAULT 0,
  "last_password_change_at" timestamp with time zone,
  "last_password_change_by" uuid REFERENCES "users"("id"),
  "created_by" uuid REFERENCES "users"("id"),
  "updated_by" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "vault_items_platform_idx" ON "vault_items" ("platform");
CREATE INDEX IF NOT EXISTS "vault_items_parent_idx" ON "vault_items" ("parent_id");

CREATE TABLE IF NOT EXISTS "vault_access" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "item_id" uuid NOT NULL REFERENCES "vault_items"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "can_reveal" boolean NOT NULL DEFAULT false,
  "granted_by" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "vault_access_once" ON "vault_access" ("item_id", "user_id");
CREATE INDEX IF NOT EXISTS "vault_access_user_idx" ON "vault_access" ("user_id");

-- Grant the new vault permission to existing director roles (those that can change limits & rules), so the
-- vault is available to directors right after deploy without re-seeding or hand-editing roles. Idempotent.
UPDATE "roles" SET "permissions" = array_append("permissions", 'vault.manage')
WHERE 'settings.manage' = ANY("permissions") AND NOT ('vault.manage' = ANY("permissions"));
