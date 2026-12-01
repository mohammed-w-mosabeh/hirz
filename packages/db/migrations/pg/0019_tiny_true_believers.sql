ALTER TABLE "networks" ADD COLUMN "public_enc" "bytea";--> statement-breakpoint
ALTER TABLE "networks" ADD COLUMN "router_remote_admin" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "networks" ADD COLUMN "router_auto_update" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "networks" ADD COLUMN "router_firmware_at" bigint;