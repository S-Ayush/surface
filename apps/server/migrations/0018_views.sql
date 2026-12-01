CREATE TABLE "custom_views" (
	"id" uuid PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"icon" text,
	"color" text,
	"scope" text NOT NULL,
	"team_id" uuid,
	"owner_id" uuid NOT NULL,
	"creator_id" uuid NOT NULL,
	"filters" jsonb NOT NULL,
	"display" jsonb NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_views_model_check" CHECK ("custom_views"."model" IN ('issue')),
	CONSTRAINT "custom_views_scope_check" CHECK ("custom_views"."scope" IN ('workspace', 'team', 'personal')),
	CONSTRAINT "custom_views_team_check" CHECK (("custom_views"."scope" = 'team') = ("custom_views"."team_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "view_defaults" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"tab" text NOT NULL,
	"display" jsonb NOT NULL,
	"updated_by_id" uuid NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "view_defaults_tab_check" CHECK ("view_defaults"."tab" IN ('all', 'active', 'backlog'))
);
--> statement-breakpoint
ALTER TABLE "custom_views" ADD CONSTRAINT "custom_views_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_views" ADD CONSTRAINT "custom_views_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_views" ADD CONSTRAINT "custom_views_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_defaults" ADD CONSTRAINT "view_defaults_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_defaults" ADD CONSTRAINT "view_defaults_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_views_team_id_idx" ON "custom_views" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "custom_views_sync_groups_idx" ON "custom_views" USING gin ("sync_groups");--> statement-breakpoint
CREATE UNIQUE INDEX "view_defaults_team_tab_idx" ON "view_defaults" USING btree ("team_id","tab");--> statement-breakpoint
CREATE INDEX "view_defaults_sync_groups_idx" ON "view_defaults" USING gin ("sync_groups");