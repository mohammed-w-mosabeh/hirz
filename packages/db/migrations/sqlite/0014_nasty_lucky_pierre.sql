CREATE TABLE `infostealer_hits` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`identity_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_key` text NOT NULL,
	`observed_at` integer,
	`details_enc` blob NOT NULL,
	`status` text NOT NULL,
	`history` text NOT NULL,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL,
	`changed_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`identity_id`) REFERENCES `identities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `infostealer_hits_uq` ON `infostealer_hits` (`identity_id`,`provider`,`provider_key`);--> statement-breakpoint
CREATE INDEX `infostealer_hits_user_idx` ON `infostealer_hits` (`user_id`);--> statement-breakpoint
ALTER TABLE `identities` ADD `stealer_checked_at` integer;--> statement-breakpoint
ALTER TABLE `identities` ADD `stealer_check_provider` text;--> statement-breakpoint
ALTER TABLE `identities` ADD `stealer_check_error` text;