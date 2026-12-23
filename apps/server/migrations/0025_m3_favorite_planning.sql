ALTER TABLE "favorites" DROP CONSTRAINT "favorites_target_check";--> statement-breakpoint
ALTER TABLE "favorites" DROP CONSTRAINT "favorites_key_check";--> statement-breakpoint
ALTER TABLE "favorites" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "favorites" ADD COLUMN "cycle_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_project_idx" ON "favorites" USING btree ("user_id","project_id") WHERE "favorites"."target" = 'project';--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_cycle_idx" ON "favorites" USING btree ("user_id","cycle_id") WHERE "favorites"."target" = 'cycle';--> statement-breakpoint
CREATE INDEX "favorites_project_id_idx" ON "favorites" USING btree ("project_id") WHERE "favorites"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "favorites_cycle_id_idx" ON "favorites" USING btree ("cycle_id") WHERE "favorites"."cycle_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_target_check" CHECK ("favorites"."target" IN ('issue', 'view', 'teamView', 'team', 'label', 'user', 'project', 'cycle'));--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_key_check" CHECK (num_nonnulls("favorites"."issue_id", "favorites"."view_id", "favorites"."team_id", "favorites"."label_id", "favorites"."target_user_id", "favorites"."project_id", "favorites"."cycle_id") = 1
        AND CASE "favorites"."target"
          WHEN 'issue' THEN "favorites"."issue_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'view' THEN "favorites"."view_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'teamView' THEN "favorites"."team_id" IS NOT NULL AND "favorites"."tab" IS NOT NULL AND "favorites"."tab" IN ('all', 'active', 'backlog')
          WHEN 'team' THEN "favorites"."team_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'label' THEN "favorites"."label_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'user' THEN "favorites"."target_user_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'project' THEN "favorites"."project_id" IS NOT NULL AND "favorites"."tab" IS NULL
          ELSE "favorites"."cycle_id" IS NOT NULL AND "favorites"."tab" IS NULL
        END);