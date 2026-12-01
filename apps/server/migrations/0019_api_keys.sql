-- PLAN-060 S3a (SPEC-060 §4.1, ADR-0032). Hand-written first statement: no API key can exist
-- before this migration, so any issue_history.api_key_id matches no key and would make the
-- foreign key at the end fail. This stops early, with a message, instead of a bare constraint
-- error. It reads the table and changes nothing: it never clears, updates or deletes those
-- values, and its message names no row. This migration runs in its own transaction, so a raise
-- here, or a failure of the foreign key below, undoes all of it (an earlier migration applied in
-- the same startup has already committed).
-- It can't catch a row that an older server copy still running writes after this check and
-- before the foreign key: the foreign key then fails and the migration is rolled back.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "issue_history" WHERE "api_key_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'Migration 0019_api_keys stopped: issue_history has rows with an api_key_id, but there are no API keys yet, so these ids match no key. They may be test or development data. This migration changed nothing and never clears these ids. Review those rows before you start Surface again.';
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"permissions" text[],
	"allow_destructive" boolean DEFAULT false NOT NULL,
	"team_ids" uuid[],
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	"revoked_by_id" uuid,
	CONSTRAINT "api_keys_permissions_check" CHECK ("api_keys"."permissions" IS NULL OR (
        cardinality("api_keys"."permissions") >= 1
        AND "api_keys"."permissions" <@ ARRAY['read', 'write', 'admin', 'create_issues', 'create_comments']::text[]
        AND cardinality("api_keys"."permissions") = (
          ('read' = ANY("api_keys"."permissions"))::int
          + ('write' = ANY("api_keys"."permissions"))::int
          + ('admin' = ANY("api_keys"."permissions"))::int
          + ('create_issues' = ANY("api_keys"."permissions"))::int
          + ('create_comments' = ANY("api_keys"."permissions"))::int
        )
      )),
	CONSTRAINT "api_keys_allow_destructive_check" CHECK (NOT "api_keys"."allow_destructive" OR "api_keys"."permissions" IS NULL OR "api_keys"."permissions" && ARRAY['write', 'admin']::text[]),
	CONSTRAINT "api_keys_team_ids_check" CHECK ("api_keys"."team_ids" IS NULL OR cardinality("api_keys"."team_ids") >= 1),
	CONSTRAINT "api_keys_revoked_check" CHECK ("api_keys"."revoked_by_id" IS NULL OR "api_keys"."revoked_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_revoked_by_id_users_id_fk" FOREIGN KEY ("revoked_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_key_hash_idx" ON "api_keys" USING btree ("key_hash");
--> statement-breakpoint
CREATE INDEX "api_keys_user_active_idx" ON "api_keys" USING btree ("user_id") WHERE "api_keys"."revoked_at" IS NULL;
--> statement-breakpoint
CREATE TABLE "api_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"member_keys_enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_settings_single_row_check" CHECK (id = 1)
);
--> statement-breakpoint
-- Hand-written, drizzle-kit does not generate it: the single settings row, as 0007 does for
-- setup_state (SPEC-060 §6.1). Members may create keys by default.
INSERT INTO "api_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Last, so the check at the top and both tables come first. A foreign key from a synced table
-- to a server-only one, with no ON DELETE action: key rows are never deleted (SPEC-060 §4.1).
ALTER TABLE "issue_history" ADD CONSTRAINT "issue_history_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;
