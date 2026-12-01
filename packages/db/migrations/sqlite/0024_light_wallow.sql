CREATE TABLE `endpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`agent_id` text,
	`source` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`os` text NOT NULL,
	`os_version` text,
	`posture` text NOT NULL,
	`reviewed_at` integer,
	`last_seen` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `endpoints_user_idx` ON `endpoints` (`user_id`);