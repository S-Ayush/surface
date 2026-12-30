CREATE TABLE "templates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"name" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'issue' NOT NULL,
	"data" jsonb NOT NULL,
	"creator_id" uuid NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "templates_kind_check" CHECK ("templates"."kind" IN ('issue')),
	CONSTRAINT "templates_name_check" CHECK (char_length("templates"."name") BETWEEN 1 AND 80),
	CONSTRAINT "templates_note_check" CHECK (char_length("templates"."note") <= 255)
);
--> statement-breakpoint
ALTER TABLE "templates" ADD CONSTRAINT "templates_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "templates" ADD CONSTRAINT "templates_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "templates_team_name_idx" ON "templates" USING btree ("team_id",lower("name"));--> statement-breakpoint
CREATE INDEX "templates_sync_groups_idx" ON "templates" USING gin ("sync_groups");