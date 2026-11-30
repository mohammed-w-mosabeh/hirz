CREATE TABLE `cli_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`enroll_hash` text,
	`enroll_expires_at` integer,
	`token_hash` text,
	`created_at` integer NOT NULL,
	`enrolled_at` integer,
	`last_seen_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cli_devices_enroll_hash_unique` ON `cli_devices` (`enroll_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `cli_devices_token_hash_unique` ON `cli_devices` (`token_hash`);--> statement-breakpoint
CREATE INDEX `cli_devices_user_idx` ON `cli_devices` (`user_id`);