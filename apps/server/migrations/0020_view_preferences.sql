CREATE TABLE "view_preferences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"target" text NOT NULL,
	"team_id" uuid,
	"view_id" uuid,
	"label_id" uuid,
	"tab" text,
	"display" jsonb NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "view_preferences_target_check" CHECK ("view_preferences"."target" IN ('team', 'view', 'myIssues', 'label')),
	CONSTRAINT "view_preferences_key_check" CHECK (("view_preferences"."target" = 'team' AND "view_preferences"."team_id" IS NOT NULL AND "view_preferences"."tab" IS NOT NULL
          AND "view_preferences"."tab" IN ('all', 'active', 'backlog')
          AND "view_preferences"."view_id" IS NULL AND "view_preferences"."label_id" IS NULL)
        OR ("view_preferences"."target" = 'view' AND "view_preferences"."view_id" IS NOT NULL AND "view_preferences"."team_id" IS NULL
          AND "view_preferences"."label_id" IS NULL AND "view_preferences"."tab" IS NULL)
        OR ("view_preferences"."target" = 'myIssues' AND "view_preferences"."tab" IS NOT NULL AND "view_preferences"."tab" IN ('assigned', 'created')
          AND "view_preferences"."team_id" IS NULL
          AND "view_preferences"."view_id" IS NULL AND "view_preferences"."label_id" IS NULL)
        OR ("view_preferences"."target" = 'label' AND "view_preferences"."label_id" IS NOT NULL AND "view_preferences"."team_id" IS NULL
          AND "view_preferences"."view_id" IS NULL AND "view_preferences"."tab" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "view_preferences_user_team_tab_idx" ON "view_preferences" USING btree ("user_id","team_id","tab") WHERE "view_preferences"."target" = 'team';--> statement-breakpoint
CREATE UNIQUE INDEX "view_preferences_user_view_idx" ON "view_preferences" USING btree ("user_id","view_id") WHERE "view_preferences"."target" = 'view';--> statement-breakpoint
CREATE UNIQUE INDEX "view_preferences_user_my_issues_idx" ON "view_preferences" USING btree ("user_id","tab") WHERE "view_preferences"."target" = 'myIssues';--> statement-breakpoint
CREATE UNIQUE INDEX "view_preferences_user_label_idx" ON "view_preferences" USING btree ("user_id","label_id") WHERE "view_preferences"."target" = 'label';--> statement-breakpoint
CREATE INDEX "view_preferences_view_id_idx" ON "view_preferences" USING btree ("view_id") WHERE "view_preferences"."view_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "view_preferences_label_id_idx" ON "view_preferences" USING btree ("label_id") WHERE "view_preferences"."label_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "view_preferences_user_updated_idx" ON "view_preferences" USING btree ("user_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "view_preferences_sync_groups_idx" ON "view_preferences" USING gin ("sync_groups");