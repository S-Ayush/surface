CREATE TABLE "document_content" (
	"id" uuid PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL,
	"body" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_content_id_check" CHECK ("document_content"."id" = "document_content"."document_id"),
	CONSTRAINT "document_content_version_check" CHECK ("document_content"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "document_search_text" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"body_text" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, CASE WHEN octet_length(normalize(body_text, NFC)) > 204800 THEN left(normalize(body_text, NFC), 51200) ELSE normalize(body_text, NFC) END)) STORED NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"icon" text,
	"color" text DEFAULT 'gray' NOT NULL,
	"team_id" uuid,
	"project_id" uuid,
	"pinned_at" timestamp (3) with time zone,
	"creator_id" uuid NOT NULL,
	"updated_by_id" uuid NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by_id" uuid,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_scope_check" CHECK (num_nonnulls("documents"."team_id", "documents"."project_id") <= 1),
	CONSTRAINT "documents_pinned_check" CHECK ("documents"."pinned_at" IS NULL OR "documents"."team_id" IS NOT NULL),
	CONSTRAINT "documents_title_check" CHECK (char_length("documents"."title") <= 255),
	CONSTRAINT "documents_color_check" CHECK ("documents"."color" IN ('gray', 'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'teal', 'cyan', 'blue', 'violet', 'pink')),
	CONSTRAINT "documents_deleted_by_check" CHECK ("documents"."deleted_by_id" IS NULL OR "documents"."deleted_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "resource_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid,
	"project_id" uuid,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"creator_id" uuid NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_links_parent_check" CHECK (num_nonnulls("resource_links"."team_id", "resource_links"."project_id") = 1),
	CONSTRAINT "resource_links_url_check" CHECK (char_length("resource_links"."url") <= 2048),
	CONSTRAINT "resource_links_title_check" CHECK (char_length("resource_links"."title") BETWEEN 1 AND 255)
);
--> statement-breakpoint
ALTER TABLE "favorites" DROP CONSTRAINT "favorites_target_check";--> statement-breakpoint
ALTER TABLE "favorites" DROP CONSTRAINT "favorites_key_check";--> statement-breakpoint
DROP INDEX "files_unclaimed_uploader_idx";--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "favorites" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "document_content" ADD CONSTRAINT "document_content_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_search_text" ADD CONSTRAINT "document_search_text_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_links" ADD CONSTRAINT "resource_links_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_links" ADD CONSTRAINT "resource_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_links" ADD CONSTRAINT "resource_links_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_content_document_id_idx" ON "document_content" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "document_content_sync_groups_idx" ON "document_content" USING gin ("sync_groups");--> statement-breakpoint
CREATE INDEX "document_search_text_search_vector_idx" ON "document_search_text" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "documents_team_id_idx" ON "documents" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "documents_project_id_idx" ON "documents" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "documents_deleted_at_idx" ON "documents" USING btree ("deleted_at") WHERE "documents"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "documents_title_tsv_idx" ON "documents" USING gin (to_tsvector('english'::regconfig, normalize(title, NFC)));--> statement-breakpoint
CREATE INDEX "documents_sync_groups_idx" ON "documents" USING gin ("sync_groups");--> statement-breakpoint
CREATE INDEX "resource_links_team_id_idx" ON "resource_links" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "resource_links_project_id_idx" ON "resource_links" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "resource_links_sync_groups_idx" ON "resource_links" USING gin ("sync_groups");--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "files_document_id_idx" ON "files" USING btree ("document_id") WHERE "files"."document_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "files_project_id_idx" ON "files" USING btree ("project_id") WHERE "files"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_document_idx" ON "favorites" USING btree ("user_id","document_id") WHERE "favorites"."target" = 'document';--> statement-breakpoint
CREATE INDEX "favorites_document_id_idx" ON "favorites" USING btree ("document_id") WHERE "favorites"."document_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "files_unclaimed_uploader_idx" ON "files" USING btree ("uploader_id") WHERE "files"."issue_id" IS NULL AND "files"."document_id" IS NULL AND "files"."project_id" IS NULL AND "files"."purpose" IN ('attachment', 'inline');--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_owner_check" CHECK (num_nonnulls("files"."issue_id", "files"."document_id", "files"."project_id") <= 1);--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_target_check" CHECK ("favorites"."target" IN ('issue', 'view', 'teamView', 'team', 'label', 'user', 'project', 'cycle', 'document'));--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_key_check" CHECK (num_nonnulls("favorites"."issue_id", "favorites"."view_id", "favorites"."team_id", "favorites"."label_id", "favorites"."target_user_id", "favorites"."project_id", "favorites"."cycle_id", "favorites"."document_id") = 1
        AND CASE "favorites"."target"
          WHEN 'issue' THEN "favorites"."issue_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'view' THEN "favorites"."view_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'teamView' THEN "favorites"."team_id" IS NOT NULL AND "favorites"."tab" IS NOT NULL AND "favorites"."tab" IN ('all', 'active', 'backlog')
          WHEN 'team' THEN "favorites"."team_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'label' THEN "favorites"."label_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'user' THEN "favorites"."target_user_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'project' THEN "favorites"."project_id" IS NOT NULL AND "favorites"."tab" IS NULL
          WHEN 'cycle' THEN "favorites"."cycle_id" IS NOT NULL AND "favorites"."tab" IS NULL
          ELSE "favorites"."document_id" IS NOT NULL AND "favorites"."tab" IS NULL
        END);