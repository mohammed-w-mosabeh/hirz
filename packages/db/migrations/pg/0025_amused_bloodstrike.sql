ALTER TABLE "endpoints" ADD COLUMN "enroll_hash" text;--> statement-breakpoint
ALTER TABLE "endpoints" ADD COLUMN "enroll_expires_at" bigint;--> statement-breakpoint
ALTER TABLE "endpoints" ADD COLUMN "token_hash" text;--> statement-breakpoint
ALTER TABLE "endpoints" ADD COLUMN "agent_version" text;--> statement-breakpoint
ALTER TABLE "endpoints" ADD COLUMN "agent_checks" jsonb;--> statement-breakpoint
ALTER TABLE "endpoints" ADD COLUMN "pending_updates" integer;--> statement-breakpoint
ALTER TABLE "endpoints" ADD CONSTRAINT "endpoints_enroll_hash_unique" UNIQUE("enroll_hash");--> statement-breakpoint
ALTER TABLE "endpoints" ADD CONSTRAINT "endpoints_token_hash_unique" UNIQUE("token_hash");