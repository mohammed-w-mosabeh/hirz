CREATE TABLE `recovery_drills` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`due_at` integer NOT NULL,
	`completed_at` integer,
	`result` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `recovery_drills_user_idx` ON `recovery_drills` (`user_id`);--> statement-breakpoint
CREATE INDEX `recovery_drills_account_idx` ON `recovery_drills` (`account_id`,`completed_at`);