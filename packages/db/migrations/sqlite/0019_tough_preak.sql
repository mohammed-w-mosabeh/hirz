ALTER TABLE `networks` ADD `public_enc` blob;--> statement-breakpoint
ALTER TABLE `networks` ADD `router_remote_admin` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `networks` ADD `router_auto_update` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `networks` ADD `router_firmware_at` integer;