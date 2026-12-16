CREATE TABLE "issue_identifier_aliases" (
	"identifier" text PRIMARY KEY NOT NULL,
	"issue_id" uuid NOT NULL,
	"from_team_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cycles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text,
	"description" text,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"state" text DEFAULT 'upcoming' NOT NULL,
	"completed_at" timestamp (3) with time zone,
	"snapshot" jsonb,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cycles_state_check" CHECK ("cycles"."state" IN ('upcoming', 'active', 'closing', 'completed')),
	CONSTRAINT "cycles_number_check" CHECK ("cycles"."number" >= 1),
	CONSTRAINT "cycles_dates_check" CHECK ("cycles"."ends_at" > "cycles"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "project_content" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"overview" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_content_id_check" CHECK ("project_content"."id" = "project_content"."project_id"),
	CONSTRAINT "project_content_version_check" CHECK ("project_content"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "project_members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_members_project_user_key" UNIQUE("project_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "project_milestones" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"target_date" date,
	"sort_order" text NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_milestones_name_check" CHECK (char_length("project_milestones"."name") BETWEEN 1 AND 120),
	CONSTRAINT "project_milestones_description_check" CHECK (char_length("project_milestones"."description") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "project_teams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_teams_project_team_key" UNIQUE("project_id","team_id")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"icon" text,
	"color" text DEFAULT 'gray' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'backlog' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"lead_id" uuid,
	"lead_team_id" uuid NOT NULL,
	"start_date" date,
	"target_date" date,
	"completed_at" timestamp (3) with time zone,
	"canceled_at" timestamp (3) with time zone,
	"archived_at" timestamp (3) with time zone,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by_id" uuid,
	"creator_id" uuid NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_name_check" CHECK (char_length("projects"."name") BETWEEN 1 AND 120),
	CONSTRAINT "projects_summary_check" CHECK (char_length("projects"."summary") <= 255),
	CONSTRAINT "projects_status_check" CHECK ("projects"."status" IN ('backlog', 'planned', 'in_progress', 'paused', 'completed', 'canceled')),
	CONSTRAINT "projects_color_check" CHECK ("projects"."color" IN ('gray', 'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'teal', 'cyan', 'blue', 'violet', 'pink')),
	CONSTRAINT "projects_priority_check" CHECK ("projects"."priority" BETWEEN 0 AND 4),
	CONSTRAINT "projects_dates_check" CHECK ("projects"."start_date" IS NULL OR "projects"."target_date" IS NULL OR "projects"."start_date" <= "projects"."target_date"),
	CONSTRAINT "projects_deleted_by_check" CHECK ("projects"."deleted_by_id" IS NULL OR "projects"."deleted_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "issue_relations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"source_team_id" uuid NOT NULL,
	"target_team_id" uuid NOT NULL,
	"source_open" boolean NOT NULL,
	"creator_id" uuid NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_relations_type_check" CHECK ("issue_relations"."type" IN ('blocks', 'related', 'duplicate')),
	CONSTRAINT "issue_relations_not_self_check" CHECK ("issue_relations"."source_id" <> "issue_relations"."target_id"),
	CONSTRAINT "issue_relations_related_order_check" CHECK ("issue_relations"."type" <> 'related' OR "issue_relations"."source_id" < "issue_relations"."target_id")
);
--> statement-breakpoint
ALTER TABLE "issue_history" DROP CONSTRAINT "issue_history_kind_check";--> statement-breakpoint
ALTER TABLE "custom_views" DROP CONSTRAINT "custom_views_model_check";--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "auto_close_parent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "auto_close_sub_issues" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "sub_issue_sort_order" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "deleted_with_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "cycle_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "project_milestone_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_identifier_aliases" ADD CONSTRAINT "issue_identifier_aliases_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_identifier_aliases" ADD CONSTRAINT "issue_identifier_aliases_from_team_id_teams_id_fk" FOREIGN KEY ("from_team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_content" ADD CONSTRAINT "project_content_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_milestones" ADD CONSTRAINT "project_milestones_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_teams" ADD CONSTRAINT "project_teams_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_teams" ADD CONSTRAINT "project_teams_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_lead_id_users_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_lead_team_id_teams_id_fk" FOREIGN KEY ("lead_team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relations" ADD CONSTRAINT "issue_relations_source_id_issues_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."issues"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relations" ADD CONSTRAINT "issue_relations_target_id_issues_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."issues"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relations" ADD CONSTRAINT "issue_relations_source_team_id_teams_id_fk" FOREIGN KEY ("source_team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relations" ADD CONSTRAINT "issue_relations_target_team_id_teams_id_fk" FOREIGN KEY ("target_team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relations" ADD CONSTRAINT "issue_relations_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_identifier_aliases_issue_id_idx" ON "issue_identifier_aliases" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cycles_team_number_idx" ON "cycles" USING btree ("team_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "cycles_team_open_idx" ON "cycles" USING btree ("team_id") WHERE "cycles"."state" IN ('active', 'closing');--> statement-breakpoint
CREATE INDEX "cycles_state_ends_at_idx" ON "cycles" USING btree ("state","ends_at");--> statement-breakpoint
CREATE INDEX "cycles_state_starts_at_idx" ON "cycles" USING btree ("state","starts_at");--> statement-breakpoint
CREATE INDEX "cycles_sync_groups_idx" ON "cycles" USING gin ("sync_groups");--> statement-breakpoint
CREATE INDEX "project_content_project_id_idx" ON "project_content" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_content_sync_groups_idx" ON "project_content" USING gin ("sync_groups");--> statement-breakpoint
CREATE INDEX "project_members_user_id_idx" ON "project_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "project_members_sync_groups_idx" ON "project_members" USING gin ("sync_groups");--> statement-breakpoint
CREATE INDEX "project_milestones_project_id_idx" ON "project_milestones" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_milestones_sync_groups_idx" ON "project_milestones" USING gin ("sync_groups");--> statement-breakpoint
CREATE INDEX "project_teams_team_id_idx" ON "project_teams" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "project_teams_sync_groups_idx" ON "project_teams" USING gin ("sync_groups");--> statement-breakpoint
CREATE INDEX "projects_lead_team_id_idx" ON "projects" USING btree ("lead_team_id");--> statement-breakpoint
CREATE INDEX "projects_deleted_at_idx" ON "projects" USING btree ("deleted_at") WHERE "projects"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "projects_sync_groups_idx" ON "projects" USING gin ("sync_groups");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_relations_type_source_target_idx" ON "issue_relations" USING btree ("type","source_id","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_relations_duplicate_source_idx" ON "issue_relations" USING btree ("source_id") WHERE "issue_relations"."type" = 'duplicate';--> statement-breakpoint
CREATE INDEX "issue_relations_source_id_idx" ON "issue_relations" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "issue_relations_target_id_idx" ON "issue_relations" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "issue_relations_sync_groups_idx" ON "issue_relations" USING gin ("sync_groups");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_parent_id_issues_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_deleted_with_id_issues_id_fk" FOREIGN KEY ("deleted_with_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_project_milestone_id_project_milestones_id_fk" FOREIGN KEY ("project_milestone_id") REFERENCES "public"."project_milestones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_parent_id_idx" ON "issues" USING btree ("parent_id") WHERE "issues"."parent_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_deleted_with_id_idx" ON "issues" USING btree ("deleted_with_id") WHERE "issues"."deleted_with_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_cycle_id_idx" ON "issues" USING btree ("cycle_id") WHERE "issues"."cycle_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_project_id_idx" ON "issues" USING btree ("project_id") WHERE "issues"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_project_milestone_id_idx" ON "issues" USING btree ("project_milestone_id") WHERE "issues"."project_milestone_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_history" ADD CONSTRAINT "issue_history_kind_check" CHECK ("issue_history"."kind" IN ('created', 'updated', 'deleted', 'restored', 'archived', 'relation_added', 'relation_removed', 'rolled_over', 'moved_team'));--> statement-breakpoint
ALTER TABLE "custom_views" ADD CONSTRAINT "custom_views_model_check" CHECK ("custom_views"."model" IN ('issue', 'project'));--> statement-breakpoint
-- Hand-written: Drizzle can't declare a column collation. Fractional keys compare in byte order.
ALTER TABLE "issues" ALTER COLUMN "sub_issue_sort_order" SET DATA TYPE text COLLATE "C";--> statement-breakpoint
ALTER TABLE "project_milestones" ALTER COLUMN "sort_order" SET DATA TYPE text COLLATE "C";
