CREATE TABLE "recents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"target" text NOT NULL,
	"issue_id" uuid,
	"target_user_id" uuid,
	"command_id" text,
	"opened_at" timestamp (3) with time zone NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recents_target_check" CHECK ("recents"."target" IN ('issue', 'user', 'command')),
	CONSTRAINT "recents_key_check" CHECK (num_nonnulls("recents"."issue_id", "recents"."target_user_id", "recents"."command_id") = 1
        AND CASE "recents"."target"
          WHEN 'issue' THEN "recents"."issue_id" IS NOT NULL
          WHEN 'user' THEN "recents"."target_user_id" IS NOT NULL
          ELSE "recents"."command_id" IS NOT NULL
        END)
);
--> statement-breakpoint
ALTER TABLE "recents" ADD CONSTRAINT "recents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recents_user_issue_idx" ON "recents" USING btree ("user_id","issue_id") WHERE "recents"."target" = 'issue';--> statement-breakpoint
CREATE UNIQUE INDEX "recents_user_user_idx" ON "recents" USING btree ("user_id","target_user_id") WHERE "recents"."target" = 'user';--> statement-breakpoint
CREATE UNIQUE INDEX "recents_user_command_idx" ON "recents" USING btree ("user_id","command_id") WHERE "recents"."target" = 'command';--> statement-breakpoint
CREATE INDEX "recents_issue_id_idx" ON "recents" USING btree ("issue_id") WHERE "recents"."issue_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "recents_user_opened_idx" ON "recents" USING btree ("user_id","opened_at");--> statement-breakpoint
CREATE INDEX "recents_sync_groups_idx" ON "recents" USING gin ("sync_groups");