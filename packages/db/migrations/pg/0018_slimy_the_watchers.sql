ALTER TABLE "networks" ADD COLUMN "wifi_enc" "bytea";--> statement-breakpoint
ALTER TABLE "networks" ADD COLUMN "wifi_security" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "networks" ADD COLUMN "wifi_wps" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "networks" ADD COLUMN "wifi_guest" text DEFAULT 'unknown' NOT NULL;