ALTER TABLE "api_idempotency" ADD COLUMN "input_hash" text;--> statement-breakpoint
ALTER TABLE "api_idempotency" ADD COLUMN "owner_role" text;--> statement-breakpoint
ALTER TABLE "api_idempotency" ADD COLUMN "visible_groups" text[];