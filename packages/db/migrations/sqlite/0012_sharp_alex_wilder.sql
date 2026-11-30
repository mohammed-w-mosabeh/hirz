CREATE TABLE `key_enrollments` (
	`key_id` text NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`key_id`, `account_id`),
	FOREIGN KEY (`key_id`) REFERENCES `security_keys`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `key_enrollments_account_idx` ON `key_enrollments` (`account_id`);--> statement-breakpoint
CREATE INDEX `key_enrollments_user_idx` ON `key_enrollments` (`user_id`);--> statement-breakpoint
CREATE TABLE `security_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`model` text,
	`location_enc` blob,
	`added_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `security_keys_user_idx` ON `security_keys` (`user_id`);