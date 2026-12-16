CREATE TABLE "favorites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"target" text NOT NULL,
	"issue_id" uuid,
	"view_id" uuid,
	"team_id" uuid,
	"label_id" uuid,
	"target_user_id" uuid,
	"tab" text,
	"sort_order" text NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorites_target_check" CHECK ("favorites"."target" IN ('issue', 'view', 'teamView', 'team', 'label', 'user')),
	CONSTRAINT "favorites_key_check" CHECK (num_nonnulls("favorites"."issue_id", "favorites"."view_id", "favorites"."team_id", "favorites"."label_id", "favorites"."target_user_id") = 1
        AND CASE "favorites"."target"
          WHEN 'issue' THEN "favorites"."issue_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'view' THEN "favorites"."view_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'teamView' THEN "favorites"."team_id" IS NOT NULL AND "favorites"."tab" IS NOT NULL AND "favorites"."tab" IN ('all', 'active', 'backlog')
          WHEN 'team' THEN "favorites"."team_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'label' THEN "favorites"."label_id" IS NOT NULL AND "favorites"."tab" IS NULL
          ELSE "favorites"."target_user_id" IS NOT NULL AND "favorites"."tab" IS NULL
        END)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_issue_idx" ON "favorites" USING btree ("user_id","issue_id") WHERE "favorites"."target" = 'issue';--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_view_idx" ON "favorites" USING btree ("user_id","view_id") WHERE "favorites"."target" = 'view';--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_team_view_idx" ON "favorites" USING btree ("user_id","team_id","tab") WHERE "favorites"."target" = 'teamView';--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_team_idx" ON "favorites" USING btree ("user_id","team_id") WHERE "favorites"."target" = 'team';--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_label_idx" ON "favorites" USING btree ("user_id","label_id") WHERE "favorites"."target" = 'label';--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_user_idx" ON "favorites" USING btree ("user_id","target_user_id") WHERE "favorites"."target" = 'user';--> statement-breakpoint
CREATE INDEX "favorites_issue_id_idx" ON "favorites" USING btree ("issue_id") WHERE "favorites"."issue_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "favorites_view_id_idx" ON "favorites" USING btree ("view_id") WHERE "favorites"."view_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "favorites_label_id_idx" ON "favorites" USING btree ("label_id") WHERE "favorites"."label_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "favorites_user_order_idx" ON "favorites" USING btree ("user_id","sort_order","id");--> statement-breakpoint
CREATE INDEX "favorites_sync_groups_idx" ON "favorites" USING gin ("sync_groups");