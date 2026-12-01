ALTER TABLE `networks` ADD `wifi_enc` blob;--> statement-breakpoint
ALTER TABLE `networks` ADD `wifi_security` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `networks` ADD `wifi_wps` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `networks` ADD `wifi_guest` text DEFAULT 'unknown' NOT NULL;