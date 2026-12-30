CREATE TABLE "notification_email_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"last_digest_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"issue_id" uuid,
	"project_id" uuid,
	"document_id" uuid,
	"type" text NOT NULL,
	"actor_id" uuid,
	"comment_id" uuid,
	"entries" jsonb NOT NULL,
	"event_count" integer NOT NULL,
	"last_event_at" timestamp (3) with time zone NOT NULL,
	"read_at" timestamp (3) with time zone,
	"snoozed_until" timestamp (3) with time zone,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" IN ('mentioned', 'assigned', 'triage_new', 'triage_outcome', 'status_changed', 'made_urgent', 'commented')),
	CONSTRAINT "notifications_record_check" CHECK (num_nonnulls("notifications"."issue_id", "notifications"."project_id", "notifications"."document_id") = 1),
	CONSTRAINT "notifications_event_count_check" CHECK ("notifications"."event_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"active" boolean NOT NULL,
	"sync_groups" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_reason_check" CHECK ("subscriptions"."reason" IN ('creator', 'assignee', 'mention', 'commenter', 'manual'))
);
--> statement-breakpoint
ALTER TABLE "event_outbox" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_email_state" ADD CONSTRAINT "notification_email_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_user_group_idx" ON "notifications" USING btree ("user_id","group_key");--> statement-breakpoint
CREATE INDEX "notifications_issue_id_idx" ON "notifications" USING btree ("issue_id") WHERE "notifications"."issue_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notifications_project_id_idx" ON "notifications" USING btree ("project_id") WHERE "notifications"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notifications_document_id_idx" ON "notifications" USING btree ("document_id") WHERE "notifications"."document_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notifications_user_last_event_idx" ON "notifications" USING btree ("user_id","last_event_at");--> statement-breakpoint
CREATE INDEX "notifications_sync_groups_idx" ON "notifications" USING gin ("sync_groups");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_user_issue_idx" ON "subscriptions" USING btree ("user_id","issue_id");--> statement-breakpoint
CREATE INDEX "subscriptions_issue_id_idx" ON "subscriptions" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "subscriptions_sync_groups_idx" ON "subscriptions" USING gin ("sync_groups");