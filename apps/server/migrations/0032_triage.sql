ALTER TABLE "issues" ADD COLUMN "triaged_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "snoozed_until" timestamp (3) with time zone;